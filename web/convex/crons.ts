import { cronJobs } from "convex/server";
import { internal } from "./_generated/api";

const crons = cronJobs();
// Przypomnienia push: sprawdzaj co 5 minut, co wypada za godzinę.
crons.interval("powiadomienia", { minutes: 5 }, internal.pushNode.tick, {});
// Ceny obserwowanych produktów: co 3 godziny jeden produkt (limit darmowych wyszukiwań).
crons.interval("ceny", { hours: 3 }, internal.pushNode.pricesTick, {});
export default crons;
