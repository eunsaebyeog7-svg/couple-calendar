// 웹 푸시 암호화·서명 확인: 받는 브라우저가 하는 대로 풀어서 원문이 나오는지, VAPID 서명이 맞는지
import assert from "node:assert/strict";
const { encrypt, vapidAuth, b64u, unb64u, cat, hkdf } = await import("./functions/notify/webpush.ts");
const te = new TextEncoder(), S = crypto.subtle, EC = { name: "ECDH", namedCurve: "P-256" };

const ua = await S.generateKey(EC, true, ["deriveBits"]);
const uaPub = new Uint8Array(await S.exportKey("raw", ua.publicKey)), auth = crypto.getRandomValues(new Uint8Array(16));
const text = JSON.stringify({ title: "서연", body: "퇴근했어? 🙂" });
const msg = await encrypt(text, b64u(uaPub), b64u(auth));
assert.deepEqual([...msg.slice(16, 21)], [0, 0, 16, 0, 65], "머리: 레코드 크기와 키 길이");
const salt = msg.slice(0, 16), as = msg.slice(21, 86);
const shared = new Uint8Array(await S.deriveBits({ name: "ECDH", public: await S.importKey("raw", as, EC, false, []) }, ua.privateKey, 256));
const ikm = await hkdf(auth, shared, cat(te.encode("WebPush: info\0"), uaPub, as), 32);
const key = await S.importKey("raw", await hkdf(salt, ikm, te.encode("Content-Encoding: aes128gcm\0"), 16), "AES-GCM", false, ["decrypt"]);
const plain = new Uint8Array(await S.decrypt({ name: "AES-GCM", iv: await hkdf(salt, ikm, te.encode("Content-Encoding: nonce\0"), 12) }, key, msg.slice(86)));
assert.equal(new TextDecoder().decode(plain.slice(0, -1)), text);
assert.equal(plain.at(-1), 2, "마지막 레코드 표시");

const pair = await S.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
const jwk = await S.exportKey("jwk", pair.privateKey);
const [, t, k] = /^vapid t=(.+), k=(.+)$/.exec(await vapidAuth("https://web.push.apple.com/abc", jwk, "https://example.com/"));
const [h, c, sig] = t.split(".");
assert.ok(await S.verify({ name: "ECDSA", hash: "SHA-256" }, pair.publicKey, unb64u(sig), te.encode(`${h}.${c}`)), "VAPID 서명");
assert.equal(JSON.parse(new TextDecoder().decode(unb64u(c))).aud, "https://web.push.apple.com");
assert.equal(k, b64u(new Uint8Array(await S.exportKey("raw", pair.publicKey))));
console.log("webpush OK — 암호화·서명 확인 통과");
