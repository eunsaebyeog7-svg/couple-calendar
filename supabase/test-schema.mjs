// schema.sql 을 Supabase 와 비슷한 껍데기(auth, storage, 역할) 위에서 실행하고 RLS·함수 동작을 확인
import { PGlite } from "@electric-sql/pglite";
import fs from "node:fs";
import assert from "node:assert/strict";

const db = new PGlite();
await db.exec(`
  create role anon; create role authenticated;
  create schema auth; create table auth.users(id uuid primary key);
  create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true),'')::uuid $$;
  create schema storage;
  create table storage.buckets(id text primary key, name text, public bool);
  create table storage.objects(id uuid primary key default gen_random_uuid(), bucket_id text, name text);
  alter table storage.objects enable row level security;
  create function storage.foldername(name text) returns text[] language sql immutable as $$
    select (string_to_array(name,'/'))[1:array_length(string_to_array(name,'/'),1)-1] $$;
  create publication supabase_realtime;
  grant usage on schema public, auth, storage to anon, authenticated;
  grant execute on function auth.uid() to authenticated;
  grant all on storage.objects to authenticated;
`);
await db.exec(fs.readFileSync(new URL("./schema.sql", import.meta.url), "utf8"));

const U = { a:"00000000-0000-0000-0000-00000000000a", b:"00000000-0000-0000-0000-00000000000b", c:"00000000-0000-0000-0000-00000000000c", d:"00000000-0000-0000-0000-00000000000d" };
for (const id of Object.values(U)) await db.query("insert into auth.users values ($1)", [id]);

// 사용자로서 실행 (RLS 적용)
async function as(u, sql, params = []) {
  await db.exec(`reset role; select set_config('request.jwt.claim.sub', '${u}', false); set role authenticated;`);
  try { return (await db.query(sql, params)).rows; } finally { await db.exec("reset role"); }
}
const fails = async (p, msg) => { await assert.rejects(p, e => (msg ? e.message.includes(msg) : true)); };

const ca = (await as(U.a, "select * from ensure_couple()"))[0];
assert.match(ca.code, /^[0-9A-F]{3}-[0-9A-F]{3}$/);
assert.equal((await as(U.a, "select * from ensure_couple()"))[0].id, ca.id, "ensure_couple 는 두 번 불러도 같은 공간");
await as(U.a, "update couples set start='2025-01-01' where id=my_couple()");
await fails(as(U.a, "update couples set code='AAA-AAA'"), "permission denied");
await as(U.a, "insert into events(couple_id,d,t,title) values (my_couple(),'2026-11-20','10:00','A 회의')");

await as(U.b, "select ensure_couple()");
await as(U.b, "insert into events(couple_id,d,title) values (my_couple(),'2026-11-21','B 하루종일')");
await fails(as(U.b, "insert into events(couple_id,d,title) values ($1,'2026-11-21','침입')", [ca.id]), "row-level security");
await fails(as(U.b, "select join_couple('XXX-XXX')"), "code_not_found");
const joined = (await as(U.b, "select * from join_couple($1)", [ca.code.toLowerCase()]))[0];
assert.equal(joined.id, ca.id);
assert.equal((await as(U.a, "select count(*)::int n from events"))[0].n, 2, "합치면 둘의 일정이 한 공간에");
assert.equal((await as(U.b, "select count(*)::int n from couples"))[0].n, 1, "B 의 빈 공간은 삭제");
assert.equal((await db.query("select count(*)::int n from couples")).rows[0].n, 1);
assert.equal((await as(U.c, "select count(*)::int n from events"))[0].n, 0, "다른 사람은 못 봄");
await as(U.c, "select ensure_couple()");
await fails(as(U.c, "select join_couple($1)", [ca.code]), "couple_full");
const cc = (await as(U.c, "select * from ensure_couple()"))[0];
await fails(as(U.a, "select join_couple($1)", [cc.code]), "already_linked");
assert.equal((await as(U.c, "select count(*)::int n from events"))[0].n, 0, "연결된 사람은 다른 코드로 못 옮겨 감");
// 상대가 올린 오늘의 우리 파일을 지울 수 있음
await as(U.b, "insert into photos(couple_id,d,path) values (my_couple(),'2026-11-25',$1)", [`${U.b}/p.jpg`]);
await as(U.b, "insert into storage.objects(bucket_id,name) values ('photos',$1)", [`${U.b}/p.jpg`]);
assert.equal((await as(U.a, "delete from storage.objects where name=$1 returning name", [`${U.b}/p.jpg`])).length, 1);
await as(U.a, "delete from photos where d='2026-11-25'");

// B 가 A 의 개인 일정은 못 지우고, 함께 일정은 지울 수 있음
await as(U.b, "delete from events where title='A 회의'");
assert.equal((await as(U.a, "select count(*)::int n from events where title='A 회의'"))[0].n, 1);
await as(U.a, "insert into events(couple_id,d,title,shared) values (my_couple(),'2026-11-22','함께 여행',true)");
await as(U.a, "insert into annivs(couple_id,name,d) values (my_couple(),'처음 만난 날','2025-01-01')");

// 사진 일정: 같은 기간을 다시 올리면 예전 사진 일정만 바뀜 (직접 넣은 일정·상대 일정은 그대로)
const imp = (u, from, to, rows) => as(u, "select import_events($1,$2,$3)", [from, to, JSON.stringify(rows)]);
await imp(U.a, "2026-12-01", "2026-12-31", [{d:"2026-12-01",end_d:"",t:"",title:"모닝"},{d:"2026-12-02",end_d:"",t:"07:00",title:"스윙"}]);
await as(U.a, "insert into events(couple_id,d,title) values (my_couple(),'2026-12-03','A 직접')");
await imp(U.a, "2026-12-01", "2026-12-31", [{d:"2026-12-05",end_d:"",t:"07:00",end_t:"15:00",title:"모닝"}]);
assert.deepEqual((await as(U.a, "select title, to_char(d,'MM-DD') d, t::text t, end_t::text end_t from events where d >= '2026-12-01' order by d")),
  [{title:"A 직접",d:"12-03",t:null,end_t:null},{title:"모닝",d:"12-05",t:"07:00:00",end_t:"15:00:00"}], "다시 올리면 사진 일정만 교체");
await imp(U.b, "2026-12-01", "2026-12-31", []);
assert.equal((await as(U.a, "select count(*)::int n from events where d >= '2026-12-01'"))[0].n, 2, "상대 사진 일정은 못 지움");
await as(U.a, "delete from events where d >= '2026-12-01'");

// 일정 색: 둘이 같이 보고, 형식이 틀리면 거절, null 이면 자동으로
await as(U.a, "select set_color('모닝','#d9480f')");
await as(U.b, "select set_color('수업','#1864ab')");
assert.deepEqual((await as(U.b, "select colors from couples"))[0].colors, {"모닝":"#d9480f","수업":"#1864ab"}, "색은 둘이 함께");
await fails(as(U.a, "select set_color('모닝','red;\" onclick=x')"), "bad_color");
await fails(as(U.a, "update couples set colors='{}'"), "permission denied");
await as(U.a, "select set_color('수업',null)");
assert.deepEqual((await as(U.a, "select colors from couples"))[0].colors, {"모닝":"#d9480f"});
await as(U.c, "select set_color('남의 색','#000000')");
assert.deepEqual((await as(U.a, "select colors from couples"))[0].colors, {"모닝":"#d9480f"}, "다른 커플 색은 못 바꿈");

// 오늘의 한줄: 각자 한 줄씩, 상대 것은 읽기만, 다른 커플은 못 봄
await as(U.a, "insert into notes(couple_id,d,body) values (my_couple(),'2026-12-04','바다 좋았다')");
await as(U.b, "insert into notes(couple_id,d,body) values (my_couple(),'2026-12-04','또 가자')");
await as(U.b, "update notes set body='남의 한줄 수정' where owner=$1", [U.a]);   // 정책상 0행
assert.deepEqual((await as(U.a, "select body from notes order by body")).map(r => r.body), ["또 가자", "바다 좋았다"]);
await fails(as(U.b, "insert into notes(couple_id,d,owner,body) values (my_couple(),'2026-12-05',$1,'가짜')", [U.a]), "row-level security");
assert.equal((await as(U.c, "select count(*)::int n from notes"))[0].n, 0, "다른 커플 한줄은 못 봄");
await as(U.a, "delete from notes"); await as(U.b, "delete from notes");

// 프로필: 닉네임은 본인과 연결된 상대만 봄, 남의 이름으로 못 만듦
for (const [u, n] of [[U.a,"민준"],[U.b,"서연"],[U.c,"하늘"],[U.d,"곰돌"]]) await as(u, "insert into profiles(nickname) values ($1)", [n]);
await fails(as(U.c, "insert into profiles(id,nickname) values ($1,'가짜')", [U.a]));
await fails(as(U.d, "update profiles set nickname='민준' where id=auth.uid()"), "duplicate");
assert.deepEqual((await as(U.b, "select nickname from profiles order by nickname")).map(r => r.nickname), ["민준", "서연"]);
assert.deepEqual((await as(U.c, "select nickname from profiles")).map(r => r.nickname), ["하늘"], "다른 커플 닉네임은 못 봄");

// 채팅: 둘만 보고, 남의 이름으로 못 보내고, 내 메시지만 고치고 지움
await as(U.a, "insert into messages(couple_id,body) values (my_couple(),'퇴근했어?')");
await as(U.b, "insert into messages(couple_id,body) values (my_couple(),'지금 가는 중')");
assert.deepEqual((await as(U.b, "select body, sender from messages order by id")), [{body:"퇴근했어?",sender:U.a},{body:"지금 가는 중",sender:U.b}]);
await fails(as(U.b, "insert into messages(couple_id,sender,body) values (my_couple(),$1,'가짜')", [U.a]), "row-level security");
await fails(as(U.c, "insert into messages(couple_id,body) values ($1,'침입')", [ca.id]), "row-level security");
await fails(as(U.a, "insert into messages(couple_id,body) values (my_couple(),'')"), "check constraint");
assert.equal((await as(U.c, "select count(*)::int n from messages"))[0].n, 0, "다른 커플 채팅은 못 봄");
await as(U.b, "update messages set body='고침', edited=true");      // 정책상 내 것만 바뀜
await as(U.b, "delete from messages where body='퇴근했어?'");        // 남의 메시지는 0행
assert.deepEqual((await as(U.a, "select body, edited from messages order by id")), [{body:"퇴근했어?",edited:false},{body:"고침",edited:true}]);
await fails(as(U.b, "update messages set sender=$1", [U.a]), "permission denied");
// 사진 메시지: 내 폴더 파일만 붙일 수 있고, 상대는 그 파일을 봄
await as(U.a, "insert into storage.objects(bucket_id,name) values ('photos',$1)", [`${U.a}/chat.jpg`]);
await as(U.a, "insert into messages(couple_id,body,image_path) values (my_couple(),'',$1)", [`${U.a}/chat.jpg`]);
assert.equal((await as(U.b, "select count(*)::int n from storage.objects where name=$1", [`${U.a}/chat.jpg`]))[0].n, 1, "상대는 채팅 사진을 봄");
assert.equal((await as(U.c, "select count(*)::int n from storage.objects"))[0].n, 0, "다른 커플은 채팅 사진을 못 봄");
await fails(as(U.b, "insert into messages(couple_id,body,image_path) values (my_couple(),'',$1)", [`${U.a}/chat.jpg`]), "row-level security");
assert.equal((await as(U.a, "delete from messages where image_path is not null returning id")).length, 1);
await as(U.a, "delete from storage.objects where name=$1", [`${U.a}/chat.jpg`]);

// 연결 끊기: B 는 B 일정만 가져감
await as(U.b, "select leave_couple()");
// 끊고 나간 사람은 예전 채팅을 못 보고, 새 사람과 연결되면 그 공간의 예전 채팅은 비워짐
assert.equal((await as(U.b, "select count(*)::int n from messages"))[0].n, 0);
await as(U.c, "insert into messages(couple_id,body) values (my_couple(),'예전 상대와 한 말')");
await as(U.b, "select join_couple($1)", [cc.code]);
assert.equal((await as(U.b, "select count(*)::int n from messages"))[0].n, 0, "새 상대는 예전 채팅을 못 봄");
await as(U.b, "select leave_couple()");
assert.deepEqual((await as(U.b, "select title from events order by title")).map(r => r.title), ["B 하루종일"]);
assert.deepEqual((await as(U.a, "select title from events order by title")).map(r => r.title), ["A 회의", "함께 여행"]);
assert.equal((await as(U.b, "select count(*)::int n from annivs"))[0].n, 0);
await fails(as(U.b, "select leave_couple()"), "not_linked");

// 사진·저장소
await as(U.a, "insert into photos(couple_id,d,path) values (my_couple(),'2026-11-20',$1)", [`${U.a}/x.jpg`]);
await as(U.a, "insert into storage.objects(bucket_id,name) values ('photos',$1)", [`${U.a}/x.jpg`]);
await fails(as(U.c, "insert into storage.objects(bucket_id,name) values ('photos',$1)", [`${U.a}/y.jpg`]), "row-level security");
assert.equal((await as(U.c, "select count(*)::int n from storage.objects"))[0].n, 0, "남의 커플 사진 못 봄");

// 알림 구독: 내 기기만 보고 지움, 같은 기기에 다른 사람이 로그인하면 그 사람 것으로
await as(U.a, "select save_push('https://web.push.apple.com/dev1','key','auth')");
assert.equal((await as(U.a, "select count(*)::int n from push_subs"))[0].n, 1);
assert.equal((await as(U.c, "select count(*)::int n from push_subs"))[0].n, 0, "남의 구독은 못 봄");
await as(U.c, "delete from push_subs");   // 남의 구독은 0행
await fails(as(U.c, "insert into push_subs(endpoint,p256dh,auth) values ('https://x/y','k','a')"), "permission denied");
await fails(as(U.c, "select save_push('http://evil.example/x','k','a')"), "check constraint");
await as(U.c, "select save_push('https://web.push.apple.com/dev1','key2','auth2')");
assert.equal((await as(U.a, "select count(*)::int n from push_subs"))[0].n, 0);
assert.deepEqual((await as(U.c, "select p256dh from push_subs")), [{ p256dh: "key2" }]);
assert.equal((await as(U.c, "delete from push_subs returning endpoint")).length, 1);

// Apple 토큰: 쓰기만, 읽기 불가
await as(U.a, "select save_apple_token('tok1')"); await as(U.a, "select save_apple_token('tok2')");
assert.equal((await as(U.a, "select count(*)::int n from apple_tokens"))[0].n, 0);
assert.equal((await db.query("select refresh_token from apple_tokens")).rows[0].refresh_token, "tok2");

// 회원 탈퇴: auth.users 삭제 → 연쇄 삭제
await db.query("delete from auth.users where id=$1", [U.a]);
assert.equal((await db.query("select count(*)::int n from profiles where id=$1", [U.a])).rows[0].n, 0);
assert.equal((await db.query("select count(*)::int n from couples where id=$1", [ca.id])).rows[0].n, 0, "혼자 남은 공간 삭제");
assert.equal((await db.query("select count(*)::int n from apple_tokens")).rows[0].n, 0);
console.log("schema OK — 모든 확인 통과");
