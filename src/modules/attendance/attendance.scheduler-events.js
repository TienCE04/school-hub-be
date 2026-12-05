import { EventEmitter } from "node:events";

// Service-level invalidation runs after commit, even if the HTTP client has
// disconnected. Keeping the signal separate avoids a scheduler/service cycle.
export const attendanceScheduleEvents = new EventEmitter();
