// Testes das regras do entregador. Rodar com: node teste.ts
import assert from "node:assert";
import { conferirLink, origemPermitida, tipoAceito } from "./src/regras.ts";

let ok = 0;
function teste(nome: string, fn: () => void) {
	fn();
	ok++;
	console.log("ok  " + nome);
}

teste("origem: só o leitor no ar e o PC", () => {
	assert.ok(origemPermitida("https://eduardonascimento01.github.io"));
	assert.ok(origemPermitida("http://localhost:8765"));
	assert.ok(origemPermitida("http://127.0.0.1:5500"));
	assert.ok(!origemPermitida(null));
	assert.ok(!origemPermitida("https://eduardonascimento01.github.io.golpe.com"));
	assert.ok(!origemPermitida("https://outro.github.io"));
	assert.ok(!origemPermitida("http://localhost.golpe.com"));
});

teste("link público passa e perde o #", () => {
	const r = conferirLink("https://pt.wikipedia.org/wiki/Recife#Hist%C3%B3ria");
	assert.strictEqual(r.url?.toString(), "https://pt.wikipedia.org/wiki/Recife");
});

teste("links recusados", () => {
	for (const ruim of [null, "", "ftp://site.com/a", "javascript:alert(1)", "file:///C:/a.txt", "isso não é link",
		"https://user:senha@site.com/", "https://site.com:8080/", "http://localhost/", "http://127.0.0.1/",
		"http://10.0.0.5/", "http://192.168.0.1/", "http://172.20.1.1/", "http://169.254.169.254/latest",
		"http://[::1]/", "http://roteador.local/", "https://x".padEnd(2100, "x")]) {
		assert.ok(conferirLink(ruim).erro, `devia recusar: ${String(ruim).slice(0, 40)}`);
	}
});

teste("não busca a si mesmo", () => {
	assert.ok(conferirLink("https://entregador.exemplo.workers.dev/?url=x", "entregador.exemplo.workers.dev").erro);
});

teste("tipos aceitos", () => {
	assert.strictEqual(tipoAceito("text/html; charset=UTF-8"), "text/html");
	assert.strictEqual(tipoAceito("application/pdf"), "application/pdf");
	assert.strictEqual(tipoAceito("image/png"), null);
	assert.strictEqual(tipoAceito(null), null);
});

console.log(`\n${ok} testes passaram.`);
