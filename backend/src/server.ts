import app from "./app";
import cron from "node-cron";
import { runReminderJob } from "./jobs/reminder.job";
import { runDepositJob } from "./jobs/deposit.job";

const PORT = Number(process.env.PORT) || 3000;

app.listen(PORT, () => {
  console.log(`✅ Lumina API running on http://localhost:${PORT}`);
});

// Recordatorios: cada 15 minutos
cron.schedule("*/15 * * * *", () => {
  runReminderJob();
});

// Señas pagadas sin aviso: cada 5 minutos, sin encimar pasadas.
let depositJobRunning = false;
cron.schedule("*/5 * * * *", async () => {
  if (depositJobRunning) return;
  depositJobRunning = true;
  try {
    await runDepositJob();
  } catch (err) {
    console.error("[deposit.job]", err);
  } finally {
    depositJobRunning = false;
  }
});
