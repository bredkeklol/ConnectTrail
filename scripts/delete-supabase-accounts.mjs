import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");

function readEnvFile() {
  const file = resolve(root, ".env");
  if (!existsSync(file)) return {};
  const entries = {};
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    const match = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/.exec(line);
    if (!match) continue;
    entries[match[1]] = match[2].replace(/^['"]|['"]$/g, "");
  }
  return entries;
}

const envFile = readEnvFile();
const supabaseUrl = (process.env.SUPABASE_URL || envFile.SUPABASE_URL || "https://xkddoyjoumfocphuoiqx.supabase.co").trim();
const serviceKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY || envFile.SUPABASE_SERVICE_ROLE_KEY || envFile.SUPABASE_SECRET_KEY || "").trim();
if (!serviceKey) {
  console.error("SUPABASE_SERVICE_ROLE_KEY tanımlı değil. Mevcut Supabase hesaplarını silmek için sunucu ortamına veya .env dosyasına service_role anahtarını ekleyin.");
  process.exit(1);
}

const confirmed = process.argv.includes("--yes");
const headers = { apikey: serviceKey, ...(serviceKey.startsWith("sb_secret_") ? {} : { authorization: `Bearer ${serviceKey}` }), "content-type": "application/json" };

async function listUsers() {
  const users = [];
  for (let page = 1; ; page += 1) {
    const response = await fetch(`${supabaseUrl}/auth/v1/admin/users?page=${page}&per_page=1000`, { headers });
    if (!response.ok) throw new Error(`Kullanıcı listesi alınamadı (${response.status}).`);
    const payload = await response.json();
    const rows = Array.isArray(payload?.users) ? payload.users : [];
    users.push(...rows);
    if (rows.length < 1000) return users;
  }
}

try {
  const users = await listUsers();
  if (!confirmed) {
    console.log(`Hedef Supabase projesi: ${supabaseUrl}`);
    console.log(`${users.length} mevcut Supabase hesabı bulundu. Silmek için komutu --yes ile çalıştırın: node scripts/delete-supabase-accounts.mjs --yes`);
    process.exit(0);
  }
  let deleted = 0;
  for (const user of users) {
    if (!user?.id) continue;
    const response = await fetch(`${supabaseUrl}/auth/v1/admin/users/${encodeURIComponent(user.id)}`, { method: "DELETE", headers });
    if (!response.ok && response.status !== 404) throw new Error(`Hesap silinemedi (${user.id}) (${response.status}).`);
    deleted += 1;
  }
  console.log(`${supabaseUrl} üzerindeki ${deleted} Supabase hesabı silindi.`);
} catch (error) {
  console.error(error instanceof Error ? error.message : "Hesaplar silinemedi.");
  process.exit(1);
}
