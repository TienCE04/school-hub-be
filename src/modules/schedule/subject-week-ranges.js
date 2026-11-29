const localDay = (value) => new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Ho_Chi_Minh", year: "numeric", month: "2-digit", day: "2-digit",
}).format(value);

export const assertSubjectStartInSemester = (startDate, semester) => {
  const firstDay = localDay(startDate);
  if (firstDay < localDay(semester.startDate) || firstDay > localDay(semester.endDate)) {
    throw new Error("Ngày học đầu tiên phải nằm trong khoảng thời gian của học kỳ");
  }
};

export const normalizeSubjectWeekRanges = (value, semester, startDate) => {
  assertSubjectStartInSemester(startDate, semester);
  if (value == null) return null;
  if (!Array.isArray(value) || value.length === 0) {
    throw new Error("weekRanges must contain at least one week range or be null");
  }
  let previousEnd = 0;
  const ranges = value.map((range) => {
    const startWeek = range?.startWeek;
    const endWeek = range?.endWeek;
    if (!Number.isInteger(startWeek) || !Number.isInteger(endWeek)
      || startWeek < 1 || endWeek < startWeek || startWeek <= previousEnd
      || endWeek > semester.totalWeeks) {
      throw new Error(`Tuần học của môn phải tăng dần, không trùng và nằm trong 1-${semester.totalWeeks}`);
    }
    previousEnd = endWeek;
    return { startWeek, endWeek };
  });

  const firstDay = localDay(startDate);
  const semesterDay = localDay(semester.startDate);
  const dayOffset = Math.floor((Date.parse(`${firstDay}T00:00:00Z`) - Date.parse(`${semesterDay}T00:00:00Z`)) / 86400000);
  const firstWeek = Math.floor(dayOffset / 7) + 1;
  if (firstWeek !== ranges[0].startWeek) {
    throw new Error(`Ngày học đầu tiên của môn phải nằm trong tuần ${ranges[0].startWeek} của học kỳ`);
  }
  return ranges;
};
