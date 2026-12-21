// 防止在已导出生产配置的终端中执行单测时读写在线库或向外发信。
for (const key of Object.keys(process.env)) {
  if (/^(XTEAM_|SUPABASE_|BETTER_AUTH_|TELEGRAM_|RESEND_)/.test(key))
    delete process.env[key];
}
process.env.NODE_ENV = "test";
