// 채팅 알림 받기 (웹 푸시). 화면 파일은 저장해 두지 않아서 앱은 항상 최신 버전으로 열림.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
// 푸시가 오면 반드시 알림을 띄움 (아이폰은 알림 없는 푸시가 몇 번 쌓이면 구독을 끊음)
self.addEventListener("push", (e) => {
  let d = {};
  try { d = e.data.json(); } catch { /* 내용 없는 푸시 */ }
  e.waitUntil(self.registration.showNotification(d.title || "우리 캘린더", { body: d.body || "새 메시지가 왔어요", icon: "icon-192.png" }));
});
// 알림을 누르면 채팅으로
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => {
    if (list[0]) { list[0].postMessage("chat"); return list[0].focus(); }
    return self.clients.openWindow("./#chat");
  }));
});
