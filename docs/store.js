// 데이터 저장소 두 가지를 같은 모양으로 제공. 화면 코드는 어느 쪽인지 몰라도 됨.
//  - makeLocal: 이 기기 localStorage (데모, 서버 설정 전)
//  - makeCloud: Supabase (커플 동기화, 채팅, 사진 저장소, AI 일정 읽기)
// 화면이 쓰는 일정 모양: {id, d, end_d, t, title, rep, who:"me"|"you"|"both", mine}
"use strict";
const LKEY = "cc.v1";
const MSG_PAGE = 100; // 채팅을 한 번에 불러오는 개수
const LDEF = {
  events: [], annivs: [], photos: {}, start: "", nickname: "", colors: {}, notes: {}, messages: [], chatSeen: 0,
  settings: { wToday: true, wAnniv: true, theme: "system", zoom: 1, nAnniv: false, nDaily: false },
  shifts: {}, // 근무 이름 → {t: 시작, e: 끝} 시간 (사진으로 추가할 때 자동 입력). ponytail: 이 기기에만 저장, 기기 간 공유가 필요하면 DB 로
};
function readLocal() {
  try { const s = JSON.parse(localStorage.getItem(LKEY) || "{}"); return { ...structuredClone(LDEF), ...s, settings: { ...LDEF.settings, ...s.settings } }; }
  catch { return structuredClone(LDEF); }
}
function writeLocal(L) { try { localStorage.setItem(LKEY, JSON.stringify(L)); return true; } catch { return false; } }
const newId = () => crypto.randomUUID?.() || String(Date.now() + Math.random());
const ts = (s) => new Date(s).getTime();

/* ------------------------------------------------------------ 이 기기 */
function makeLocal(L, persist, demo) {
  const nick = () => L.nickname || (demo ? "민준" : "나");
  return {
    cloud: false,
    async load() {
      return {
        events: L.events.map((e) => ({ rep: "none", end_d: null, ...e, mine: e.who !== "you" })),
        annivs: L.annivs, photos: L.photos, start: L.start, colors: L.colors, notes: L.notes, messages: [...L.messages],
        couple: { code: "DEMO-01", linked: demo, partner: demo ? "서연" : "" },
        me: { id: "me", nickname: nick() },
      };
    },
    async addEvent(e) { L.events.push({ ...e, id: newId(), who: e.shared ? "both" : "me" }); persist(); },
    async updateEvent(id, e) { const x = L.events.find((v) => v.id === id); Object.assign(x, e, { imported: false, who: e.shared ? "both" : x.who === "you" ? "you" : "me" }); persist(); },
    async delEvent(id) { L.events = L.events.filter((v) => v.id !== id); persist(); },
    async importEvents(rows, from, to) {
      L.events = L.events.filter((e) => !(e.imported && e.who === "me" && e.d >= from && e.d <= to));
      for (const r of rows) L.events.push({ id: newId(), d: r.d, end_d: r.end_d || null, t: r.t || "", end_t: r.end_t || "", title: r.title, rep: "none", who: "me", imported: true });
      persist();
    },
    async addAnniv(a) { L.annivs.push({ ...a, id: newId() }); persist(); },
    async delAnniv(id) { L.annivs = L.annivs.filter((v) => v.id !== id); persist(); },
    async setStart(d) { L.start = d; persist(); },
    async setColor(t, c) { if (c) L.colors[t] = c; else delete L.colors[t]; persist(); },
    async setNote(d, body) { L.notes[d] = { ...L.notes[d], me: body }; if (!body) delete L.notes[d].me; persist(); },
    async listMessages() { return []; },
    async sendMessage(text, img) {
      const m = { id: Date.now(), mine: true, text, t: Date.now(), img: img || null };
      L.messages.push(m);
      if (!persist()) { L.messages.pop(); throw new Error("full"); }
      return { ...m };
    },
    async editMessage(id, text) { const m = L.messages.find((x) => x.id === id); Object.assign(m, { text, edited: true }); persist(); return { ...m }; },
    async delMessage(m) { L.messages = L.messages.filter((x) => x.id !== m.id); persist(); },
    async setPhoto(d, dataUrl) { L.photos[d] = dataUrl; if (!persist()) { delete L.photos[d]; throw new Error("full"); } },
    async delPhoto(d) { delete L.photos[d]; persist(); },
    async setNickname(n) { L.nickname = n; persist(); },
    async savePush() {}, async dropPush() {}, notify() {},
    async join() { throw new Error("needs_login"); },
    async leave() { throw new Error("needs_login"); },
    async deleteAccount() {},
    async parse() { return null; }, // null = 예시 결과 사용
  };
}

/* ------------------------------------------------------------ Supabase */
function makeCloud(sb, user, onRemoteChange, onChat) {
  let cid = null, channel = null, timer = null, stopped = false;
  const ok = ({ data, error }) => { if (error) throw error; return data; };
  const blob = async (dataUrl) => (await fetch(dataUrl)).blob();
  const signed = async (bucket, paths) => {
    if (!paths.length) return {};
    const rows = ok(await sb.storage.from(bucket).createSignedUrls(paths, 3600));
    return Object.fromEntries(rows.filter((r) => r.signedUrl).map((r) => [r.path, r.signedUrl]));
  };
  const upload = async (bucket, dataUrl) => {
    const path = `${user.id}/${newId()}.jpg`;
    ok(await sb.storage.from(bucket).upload(path, await blob(dataUrl), { contentType: "image/jpeg" }));
    return path;
  };
  const removeFile = (bucket, path) => path && sb.storage.from(bucket).remove([path]);
  // 화면이 쓰는 채팅 메시지 모양: {id, mine, text, t, edited, path, img}. 사진은 1시간짜리 주소로
  const msg = (m, urls) => ({ id: m.id, mine: m.sender === user.id, text: m.body, t: ts(m.created_at), edited: m.edited, path: m.image_path, img: urls[m.image_path] || null });
  const msgs = async (rows) => { const urls = await signed("photos", rows.map((r) => r.image_path).filter(Boolean)); return rows.map((r) => msg(r, urls)); };

  function subscribe() {
    if (channel) sb.removeChannel(channel);
    if (stopped) return;
    const again = () => { clearTimeout(timer); timer = setTimeout(onRemoteChange, 300); };
    channel = sb.channel("couple-" + cid);
    for (const table of ["events", "annivs", "photos", "couple_members", "notes"])
      channel.on("postgres_changes", { event: "*", schema: "public", table, filter: `couple_id=eq.${cid}` }, again);
    channel.on("postgres_changes", { event: "*", schema: "public", table: "couples", filter: `id=eq.${cid}` }, again);
    // 삭제 이벤트에는 couple_id 가 안 실려 와서 필터가 안 맞음 → 필터 없이 받음 (RLS 가 내 커플 것만 보냄)
    for (const table of ["events", "annivs", "photos", "notes"])
      channel.on("postgres_changes", { event: "DELETE", schema: "public", table }, again);
    // 채팅은 전체를 다시 읽지 않고 바뀐 메시지만 바로 반영 (놓친 건 다음 load 때 채워짐)
    for (const event of ["INSERT", "UPDATE"])
      channel.on("postgres_changes", { event, schema: "public", table: "messages", filter: `couple_id=eq.${cid}` }, (p) => msgs([p.new]).then(([m]) => onChat("put", m), () => {}));
    channel.on("postgres_changes", { event: "DELETE", schema: "public", table: "messages" }, (p) => onChat("del", { id: p.old.id }));
    channel.subscribe();
  }

  const api = {
    cloud: true,
    async load() {
      const couple = ok(await sb.rpc("ensure_couple"));
      if (couple.id !== cid) { cid = couple.id; subscribe(); }
      const [members, events, annivs, photos, notes, messages] = await Promise.all([
        sb.from("couple_members").select("user_id").then(ok),
        sb.from("events").select("*").then(ok),
        sb.from("annivs").select("*").then(ok),
        sb.from("photos").select("d,path").then(ok),
        sb.from("notes").select("d,owner,body").then(ok),
        sb.from("messages").select("id,sender,body,created_at,edited,image_path").order("id", { ascending: false }).limit(MSG_PAGE).then(ok),
      ]);
      const ids = members.map((m) => m.user_id);
      const profiles = ok(await sb.from("profiles").select("id,nickname").in("id", ids));
      const nick = (id) => profiles.find((p) => p.id === id)?.nickname;
      const partnerId = ids.find((id) => id !== user.id);
      const urls = await signed("photos", [...photos.map((p) => p.path), ...messages.map((m) => m.image_path).filter(Boolean)]);
      return {
        events: events.map((e) => ({
          id: e.id, d: e.d, end_d: e.end_d, t: e.t ? e.t.slice(0, 5) : "", end_t: e.end_t ? e.end_t.slice(0, 5) : "", title: e.title, rep: e.rep, imported: e.imported,
          who: e.shared ? "both" : e.owner === user.id ? "me" : "you", mine: e.owner === user.id || e.shared,
        })),
        annivs, start: couple.start || "", colors: couple.colors || {}, messages: messages.reverse().map((m) => msg(m, urls)),
        notes: notes.reduce((m, n) => ((m[n.d] ??= {})[n.owner === user.id ? "me" : "you"] = n.body, m), {}),
        photos: Object.fromEntries(photos.filter((p) => urls[p.path]).map((p) => [p.d, urls[p.path]])),
        couple: { code: couple.code, linked: !!partnerId, partner: partnerId ? nick(partnerId) || "상대방" : "" },
        me: { id: user.id, nickname: nick(user.id) || "" },
      };
    },
    async addEvent(e) { ok(await sb.from("events").insert({ couple_id: cid, d: e.d, end_d: e.end_d, t: e.t || null, end_t: e.end_t || null, title: e.title, rep: e.rep, shared: e.shared })); },
    async updateEvent(id, e) { ok(await sb.from("events").update({ d: e.d, end_d: e.end_d, t: e.t || null, end_t: e.end_t || null, title: e.title, rep: e.rep, shared: e.shared, imported: false }).eq("id", id)); }, // 직접 고친 일정은 다음 사진에 안 바뀜
    async delEvent(id) { ok(await sb.from("events").delete().eq("id", id)); },
    async importEvents(rows, from, to) {
      ok(await sb.rpc("import_events", { p_from: from, p_to: to, p_rows: rows.map((r) => ({ d: r.d, end_d: r.end_d || "", t: r.t || "", end_t: r.end_t || "", title: r.title })) }));
    },
    async addAnniv(a) { ok(await sb.from("annivs").insert({ couple_id: cid, name: a.name, d: a.d, yearly: a.yearly })); },
    async delAnniv(id) { ok(await sb.from("annivs").delete().eq("id", id)); },
    async setStart(d) { ok(await sb.from("couples").update({ start: d || null }).eq("id", cid)); },
    async setColor(t, c) { ok(await sb.rpc("set_color", { p_title: t, p_color: c })); },
    async setNote(d, body) {
      if (body) ok(await sb.from("notes").upsert({ couple_id: cid, d, owner: user.id, body }));
      else ok(await sb.from("notes").delete().eq("d", d).eq("owner", user.id));
    },
    async listMessages(before) {
      return (await msgs(ok(await sb.from("messages").select("id,sender,body,created_at,edited,image_path").lt("id", before).order("id", { ascending: false }).limit(MSG_PAGE)))).reverse();
    },
    async sendMessage(text, img) {
      const image_path = img ? await upload("photos", img) : null;
      return (await msgs([ok(await sb.from("messages").insert({ couple_id: cid, body: text, image_path }).select().single())]))[0];
    },
    async editMessage(id, text) { return (await msgs([ok(await sb.from("messages").update({ body: text, edited: true }).eq("id", id).select().single())]))[0]; },
    async delMessage(m) { ok(await sb.from("messages").delete().eq("id", m.id)); await removeFile("photos", m.path); },
    async setPhoto(d, dataUrl) {
      const old = ok(await sb.from("photos").select("path").eq("d", d).maybeSingle());
      const path = await upload("photos", dataUrl);
      if (old) await removeFile("photos", old.path);   // 행이 남아 있을 때 지워야 저장소 정책 통과
      ok(await sb.from("photos").upsert({ couple_id: cid, d, path, owner: user.id }));
    },
    async delPhoto(d) {
      const old = ok(await sb.from("photos").select("path").eq("d", d).maybeSingle());
      if (old) await removeFile("photos", old.path);
      ok(await sb.from("photos").delete().eq("d", d));
    },
    async setNickname(n) {
      const { error } = await sb.from("profiles").upsert({ id: user.id, nickname: n });
      if (error?.code === "23505") throw new Error("nickname_taken");
      if (error) throw error;
    },
    // 채팅 알림: 이 기기의 구독을 저장·삭제, 방금 보낸 메시지를 상대 기기로 알림 (실패해도 채팅은 그대로)
    async savePush(s) { ok(await sb.rpc("save_push", { p_endpoint: s.endpoint, p_p256dh: s.keys.p256dh, p_auth: s.keys.auth })); },
    async dropPush(endpoint) { ok(await sb.from("push_subs").delete().eq("endpoint", endpoint)); },
    notify(id) { sb.functions.invoke("notify", { body: { id } }).catch(() => {}); },
    async join(code) { ok(await sb.rpc("join_couple", { p_code: code })); },
    async leave() { ok(await sb.rpc("leave_couple")); },
    async deleteAccount() { ok(await sb.functions.invoke("delete-account", { method: "POST" })); },
    async parse(image, today) { return ok(await sb.functions.invoke("parse-schedule", { body: { image, today } })).events; },
    stop() { stopped = true; clearTimeout(timer); if (channel) sb.removeChannel(channel); channel = null; },
  };
  return api;
}
