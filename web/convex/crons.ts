import { cronJobs } from "convex/server";
import { internal } from "./_generated/api";

const crons = cronJobs();
// Przypomnienia push: sprawdzaj co 5 minut, co wypada za godzinę.
crons.interval("powiadomienia", { minutes: 5 }, internal.pushNode.tick, {});
export default crons;
