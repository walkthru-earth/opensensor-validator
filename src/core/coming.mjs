// Whether a board can still be about to send what a store does not have yet. A board sends one object after the other, a data
// file, then its File Item, the oldest file first. It sends the Collection only when no file waits. A failed upload is tried
// again after 30 seconds, and each wait is twice the one before, up to one hour. All times here are in milliseconds.
const MINUTE = 60_000;

// For a file whose upload time is not known, such as in a local folder. Then only the end of the file counts. It waits for the
// end of its 15 minute window, and the others are for the upload with its first tries again.
const NO_TIME_MS = 30 * MINUTE;
// The time for the next object. The seven tries after a failed one begin within 63.5 minutes, and the tries take time too.
const NEXT_MS = 75 * MINUTE;
// A file that was sent more than this after its window had to wait, so the board was offline and others can wait too.
const WAITED_MS = 30 * MINUTE;
// The time in which a board sends all that waited. The files of one month take about 7 hours.
const CATCH_UP_MS = 480 * MINUTE;

// In both directions. A file can come while the run reads, and a time that is far ahead must not hide a fault.
const isNear = (now, at, most) => Math.abs(now - at) <= most;

// Whether the next object can still come after a file with this end. uploaded is undefined when the store does not say it.
export const isNextComing = (now, { uploaded, end }) => (uploaded === undefined ? isNear(now, end, NO_TIME_MS) : isNear(now, uploaded, NEXT_MS));

// Whether the Collection has to have these files by now, which it lacks. Each one has an upload time. After a file that did not
// wait nothing older is left to send, so the Collection comes next. The oldest upload decides, since the newest one is always
// new while a board sends files and never its Collection.
export const isCollectionDue = (now, files) => files.some(({ uploaded, windowEnd }) => !isNear(now, uploaded, uploaded - windowEnd > WAITED_MS ? CATCH_UP_MS : NEXT_MS));
