import { cronJobs } from "convex/server";
import { internal } from "./_generated/api";

const crons = cronJobs();
// Przypomnienia push: sprawdzaj co 5 minut, co wypada za godzinę.
crons.interval("powiadomienia", { minutes: 5 }, internal.pushNode.tick, {});
// Ceny obserwowanych produktów: co godzinę sprawdza, czy w Warszawie jest 10:00 (zmiana czasu), wtedy raz dziennie.
crons.cron("ceny", "5 * * * *", internal.pushNode.pricesTick, {});
// Darmowe gry: co 2 godziny sprawdza nowe darmowe gry (Steam, Epic, GOG, EA) i powiadamia chętnych.
crons.cron("darmowe gry", "35 */2 * * *", internal.pushNode.freeTick, {});
export default crons;
