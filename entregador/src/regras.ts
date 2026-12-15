// regras.ts: as regras do entregador, sem nada da Cloudflare.
// Por isso dá para testar no Node (teste.ts).

// Só estes sites podem pedir entregas (o leitor no ar e o leitor no PC).
export const ORIGENS_FIXAS = ["https://eduardonascimento01.github.io"];
const ORIGEM_LOCAL = /^http:\/\/(localhost|127\.0\.0\.1)(:\d{1,5})?$/;

export function origemPermitida(origem: string | null): boolean {
	if (!origem) return false;
	return ORIGENS_FIXAS.includes(origem) || ORIGEM_LOCAL.test(origem);
}

// Tipos de arquivo que o leitor sabe ler.
export const TIPOS_ACEITOS = ["text/html", "application/xhtml+xml", "text/plain", "application/pdf"];

export function tipoAceito(contentType: string | null): string | null {
	const tipo = (contentType || "").split(";")[0].trim().toLowerCase();
	return TIPOS_ACEITOS.includes(tipo) ? tipo : null;
}

// Endereço de computador interno ou do próprio PC: o entregador não busca.
function enderecoInterno(host: string): boolean {
	const h = host.replace(/^\[|\]$/g, "").toLowerCase();
	if (h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") || h.endsWith(".internal")) return true;
	if (h.includes(":")) return true; // IPv6 escrito direto: não precisa para ler artigos
	const ip = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
	if (!ip) return false;
	const [a, b] = [Number(ip[1]), Number(ip[2])];
	return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) ||
		(a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
}

// Confere o link pedido. Devolve o endereço limpo ou o motivo da recusa.
export function conferirLink(texto: string | null, hostDoEntregador = ""): { url?: URL; erro?: string } {
	if (!texto) return { erro: "Falta o link." };
	if (texto.length > 2000) return { erro: "O link é grande demais." };
	let url: URL;
	try {
		url = new URL(texto.trim());
	} catch {
		return { erro: "Isso não parece um link. Ele deve começar com https://" };
	}
	if (url.protocol !== "https:" && url.protocol !== "http:") return { erro: "Só links que começam com http:// ou https://." };
	if (url.username || url.password) return { erro: "Link com usuário e senha não é aceito." };
	if (url.port && url.port !== "80" && url.port !== "443") return { erro: "Link com porta diferente não é aceito." };
	if (enderecoInterno(url.hostname)) return { erro: "Esse endereço é de uma rede interna." };
	if (hostDoEntregador && url.hostname === hostDoEntregador) return { erro: "O entregador não busca a si mesmo." };
	url.hash = "";
	return { url };
}
