import { createApp, loadConfig } from './app.js';

const cfg = loadConfig();
const app = createApp(cfg);
const port = await app.start();
console.log(`e-CHL en écoute sur ${cfg.publicUrl} (port ${port}, authentification ${cfg.authMode}, mail ${cfg.smtp.host ? 'SMTP ' + cfg.smtp.host : 'fichiers ' + cfg.outboxDir})`);
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, async () => { await app.stop(); app.db.close(); process.exit(0); });
