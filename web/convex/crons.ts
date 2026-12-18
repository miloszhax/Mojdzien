import { cronJobs } from "convex/server";
import { internal } from "./_generated/api";

const crons = cronJobs();
// Przypomnienia push: sprawdzaj co 5 minut, co wypada za godzinę.
crons.interval("powiadomienia", { minutes: 5 }, internal.pushNode.tick, {});
// Ceny obserwowanych produktów: co godzinę sprawdza, czy w Warszawie jest 10:00 (zmiana czasu), wtedy raz dziennie.
crons.cron("ceny", "5 * * * *", internal.pushNode.pricesTick, {});
// Darmowe gry: co 2 godziny sprawdza nowe darmowe gry (Steam, Epic, GOG, EA) i powiadamia chętnych.
crons.cron("darmowe gry", "35 */2 * * *", internal.pushNode.freeTick, {});
// Promocje gier z „Chcę kupić” (Kamil 2026-12-17): co 2 godziny, powiadomienie o nowej promocji lub niższej cenie.
crons.cron("promocje gier", "50 */2 * * *", internal.pushNode.gamesTick, {});
// Fortnite (Kamil 2026-12-18): codziennie o 10:00 (Warszawa) sprawdza, czy obserwowane przedmioty są w sklepie.
crons.cron("sklep fortnite", "8 * * * *", internal.pushNode.fnTick, {});
export default crons;
