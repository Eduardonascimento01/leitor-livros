// index.ts: o "entregador" do Leitor de Livros.
// O navegador não deixa um site baixar páginas de outro site (regra CORS).
// Este Worker roda na Cloudflare, busca a página pedida e devolve para o leitor.
// Ele só atende o leitor (confere a origem), só busca páginas públicas e
// só devolve HTML, texto ou PDF, com limite de tamanho e de tempo.
import { conferirLink, origemPermitida, tipoAceito } from "./regras.ts";

const LIMITE_BYTES = 20 * 1024 * 1024; // 20 MB
const TEMPO_LIMITE_MS = 20_000; // 20 segundos

function cabecalhosBase(origem: string | null): Headers {
	const h = new Headers({
		"Cache-Control": "no-store",
		"X-Content-Type-Options": "nosniff",
		// Se alguém abrir o endereço direto, a página não roda nada
		"Content-Security-Policy": "sandbox; default-src 'none'",
		"Referrer-Policy": "no-referrer",
		Vary: "Origin",
	});
	if (origem && origemPermitida(origem)) {
		h.set("Access-Control-Allow-Origin", origem);
		h.set("Access-Control-Expose-Headers", "X-Tipo, X-Charset, X-Endereco-Final");
	}
	return h;
}

function erro(status: number, mensagem: string, origem: string | null): Response {
	const h = cabecalhosBase(origem);
	h.set("Content-Type", "application/json; charset=utf-8");
	return new Response(JSON.stringify({ erro: mensagem }), { status, headers: h });
}

// Lê a resposta aos poucos e para se passar do limite
async function lerComLimite(corpo: ReadableStream<Uint8Array>): Promise<Uint8Array | null> {
	const leitor = corpo.getReader();
	const partes: Uint8Array[] = [];
	let total = 0;
	for (;;) {
		const { done, value } = await leitor.read();
		if (done) break;
		total += value.byteLength;
		if (total > LIMITE_BYTES) {
			await leitor.cancel();
			return null;
		}
		partes.push(value);
	}
	const junto = new Uint8Array(total);
	let pos = 0;
	for (const p of partes) {
		junto.set(p, pos);
		pos += p.byteLength;
	}
	return junto;
}

export default {
	async fetch(request: Request): Promise<Response> {
		const origem = request.headers.get("Origin");
		if (!origemPermitida(origem)) return erro(403, "Este entregador só atende o Leitor de Livros.", null);
		if (request.method === "OPTIONS") {
			const h = cabecalhosBase(origem);
			h.set("Access-Control-Allow-Methods", "GET");
			h.set("Access-Control-Max-Age", "86400");
			return new Response(null, { status: 204, headers: h });
		}
		if (request.method !== "GET") return erro(405, "Só pedidos do tipo GET.", origem);

		const aqui = new URL(request.url);
		const { url, erro: motivo } = conferirLink(aqui.searchParams.get("url"), aqui.hostname);
		if (!url) return erro(400, motivo || "Link inválido.", origem);

		let resposta: Response;
		try {
			resposta = await fetch(url.toString(), {
				redirect: "follow",
				signal: AbortSignal.timeout(TEMPO_LIMITE_MS),
				headers: {
					"User-Agent": "Mozilla/5.0 (compatible; LeitorDeLivros/1.0; leitura em voz alta)",
					Accept: "text/html,application/xhtml+xml,text/plain,application/pdf;q=0.9,*/*;q=0.5",
					"Accept-Language": "pt-BR,pt;q=0.9,en;q=0.6",
				},
			});
		} catch (e) {
			const tempo = e instanceof Error && e.name === "TimeoutError";
			return erro(504, tempo ? "O site demorou demais para responder." : "Não consegui falar com esse site.", origem);
		}

		// O site pode ter mandado para outro endereço: confere de novo
		const final = conferirLink(resposta.url || url.toString(), aqui.hostname);
		if (!final.url) return erro(400, final.erro || "O site mandou para um endereço não aceito.", origem);

		if (!resposta.ok) {
			const dica = resposta.status === 401 || resposta.status === 403
				? "Esse site não deixou ler (pode pedir login ou bloquear robôs)."
				: resposta.status === 404 ? "Essa página não existe mais." : "O site respondeu com erro.";
			return erro(502, `${dica} (código ${resposta.status})`, origem);
		}
		const tipo = tipoAceito(resposta.headers.get("Content-Type"));
		if (!tipo) return erro(415, "Esse link não é de um texto, página ou PDF.", origem);
		const tamanho = Number(resposta.headers.get("Content-Length") || 0);
		if (tamanho > LIMITE_BYTES || !resposta.body) {
			return erro(413, "O arquivo é grande demais (limite de 20 MB).", origem);
		}
		const bytes = await lerComLimite(resposta.body);
		if (!bytes) return erro(413, "O arquivo é grande demais (limite de 20 MB).", origem);

		const h = cabecalhosBase(origem);
		// Sempre como "arquivo binário": o navegador nunca mostra a página de outro site aqui
		h.set("Content-Type", "application/octet-stream");
		h.set("X-Tipo", tipo);
		const charset = /charset=["']?([\w-]{1,40})/i.exec(resposta.headers.get("Content-Type") || "");
		if (charset) h.set("X-Charset", charset[1].toLowerCase());
		h.set("X-Endereco-Final", final.url.toString());
		return new Response(bytes, { status: 200, headers: h });
	},
} satisfies ExportedHandler;
