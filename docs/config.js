// 앱 설정. Supabase 프로젝트를 만든 뒤 아래 두 값을 바꾸면 로그인이 켜져요.
// anon key는 공개용 키라 저장소에 올려도 괜찮아요 (데이터 보호는 schema.sql의 RLS가 담당).
// service_role key는 절대 여기에 넣지 마세요.
window.APP_CONFIG = {
  SUPABASE_URL: "https://pesziygohhmzzdefqaim.supabase.co",
  SUPABASE_ANON_KEY: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InBlc3ppeWdvaGhtenpkZWZxYWltIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTYzMTc5MzksImV4cCI6MjExMTg5MzkzOX0.n9TTEfD-tE-G_TBYI8byhCoUV1-Azsa0BfsZh-BDqAg",
  NATIVE_REDIRECT: "com.eunsaebyeog.couplecalendar://auth",   // 앱 ID와 같아야 함 (capacitor.config.json)
  SITE_URL: "https://eunsaebyeog7-svg.github.io/couple-calendar/",
  VAPID_PUBLIC_KEY: "BAZUt3wwGtAN_4GXVK49gRmNnyfjIywjn9sWsJsxm-GmiRwFa6CdIh7lkyTCfRVPlzQ6KyQ2O3AX-aeP8DopDWs",   // 채팅 알림(웹 푸시) 공개키. 개인키는 서버 비밀값에만 (supabase/functions/notify)
};
