// Timetables use a Vietnamese calendar date and wall-clock times. Older rows
// may store the date at 17:00 or use unrelated date anchors for the time fields.
export const getScheduleImportKey = (subject) => {
  const local = (value) => new Date(new Date(value).getTime() + 7 * 60 * 60_000).toISOString();
  return JSON.stringify([
    subject.subjectCode, subject.classCode, local(subject.startDate).slice(0, 10),
    local(subject.startTime).slice(11, 19), local(subject.endTime).slice(11, 19),
  ]);
};
