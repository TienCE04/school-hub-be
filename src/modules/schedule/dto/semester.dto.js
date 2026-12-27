const vietnamDay = (value) => new Date(value.getTime() + 7 * 60 * 60_000).toISOString().slice(0, 10);
const MAX_SEMESTER_WEEKS = 104;

const parsePositiveId = (value, fieldName) => {
  if (value === "" || value === null || value === undefined || typeof value === "boolean") {
    throw new Error(`Invalid ${fieldName}`);
  }
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new Error(`Invalid ${fieldName}`);
  }
  return parsed;
};

const normalizeSemesterStartDate = (value) => {
  if (value == null || value === "") throw new Error("Invalid semester startDate");
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) throw new Error("Invalid semester startDate");
  return new Date(`${vietnamDay(parsed)}T00:00:00+07:00`);
};

export const calculateSemesterEndDate = (startDate, totalWeeks) => {
  if (!(startDate instanceof Date) || Number.isNaN(startDate.getTime())) throw new Error("Invalid semester startDate");
  if (!Number.isSafeInteger(totalWeeks) || totalWeeks < 1) throw new Error("totalWeeks must be a positive integer");
  if (totalWeeks > MAX_SEMESTER_WEEKS) throw new Error(`totalWeeks must not exceed ${MAX_SEMESTER_WEEKS}`);
  const lastDay = new Date(`${vietnamDay(startDate)}T00:00:00Z`);
  lastDay.setUTCDate(lastDay.getUTCDate() + totalWeeks * 7 - 1);
  if (Number.isNaN(lastDay.getTime())) throw new Error("totalWeeks is too large");
  lastDay.setUTCDate(lastDay.getUTCDate() + (7 - lastDay.getUTCDay()) % 7);
  return new Date(`${lastDay.toISOString().slice(0, 10)}T23:59:59.999+07:00`);
};

const normalizeSemesterWeekRanges = (value, totalWeeks) => {
  const ranges = value ?? [{ startWeek: 1, endWeek: totalWeeks }];
  if (!Array.isArray(ranges) || ranges.length === 0) throw new Error("weekRanges must contain at least one week range");
  let previousEnd = 0;
  return ranges.map((range) => {
    const startWeek = Array.isArray(range) ? range[0] : range?.startWeek;
    const endWeek = Array.isArray(range) ? range[1] : range?.endWeek;
    if (!Number.isInteger(startWeek) || !Number.isInteger(endWeek)
      || startWeek < 1 || endWeek < startWeek || startWeek <= previousEnd || endWeek > totalWeeks) {
      throw new Error(`weekRanges must be ordered, non-overlapping and within 1-${totalWeeks}`);
    }
    previousEnd = endWeek;
    return { startWeek, endWeek };
  });
};

export const createSemesterDto = (data) => {
  const { semesterName, startDate } = data;
  if (!String(semesterName || "").trim() || !startDate || data.totalWeeks === undefined) {
    throw new Error("Missing required semester info");
  }

  const parsedStartDate = normalizeSemesterStartDate(startDate);
  const totalWeeks = Number(data.totalWeeks);
  const endDate = calculateSemesterEndDate(parsedStartDate, totalWeeks);

  return {
    semesterName: String(semesterName).trim(),
    startDate: parsedStartDate,
    endDate,
    totalWeeks,
    weekRanges: normalizeSemesterWeekRanges(data.weekRanges, totalWeeks),
  };
};

export const updateSemesterDto = (data, currentSemester) => {
  const nextName = data.semesterName === undefined
    ? currentSemester.semesterName
    : String(data.semesterName).trim();
  const nextStartDate = data.startDate === undefined
    ? normalizeSemesterStartDate(currentSemester.startDate)
    : normalizeSemesterStartDate(data.startDate);
  if (!nextName) throw new Error("semesterName is required");
  const totalWeeks = data.totalWeeks === undefined ? currentSemester.totalWeeks : Number(data.totalWeeks);
  const endDate = calculateSemesterEndDate(nextStartDate, totalWeeks);

  return {
    semesterName: nextName,
    startDate: nextStartDate,
    endDate,
    totalWeeks,
    weekRanges: normalizeSemesterWeekRanges(data.weekRanges ?? currentSemester.weekRanges, totalWeeks),
  };
};

export const createSubjectDto = (data) => {
  const {
    title,
    subjectCode,
    classCode,
    location,
    session,
    startTime,
    endTime,
    startDate,
    weekRanges,
    teacherId,
    studentIds,
    classId
  } = data;

  if (!String(title || "").trim() || !String(subjectCode || "").trim()) {
    throw new Error("Missing required subject fields");
  }

  if (!startTime || !endTime || !startDate) {
    throw new Error("Missing datetime fields (startTime, endTime, startDate)");
  }

  if (!String(location || "").trim() || !["MORNING", "AFTERNOON", "EVENING"].includes(session)) {
    throw new Error("Missing location or session");
  }

  const parsedStartTime = new Date(startTime);
  const parsedEndTime = new Date(endTime);
  const parsedStartDate = new Date(startDate);
  if ([parsedStartTime, parsedEndTime, parsedStartDate].some((date) => Number.isNaN(date.getTime()))) {
    throw new Error("Invalid subject datetime");
  }
  if (parsedEndTime <= parsedStartTime) throw new Error("endTime must be after startTime");

  const finalClassCode = String(classCode ?? "").trim();

  const parsedTeacherId = teacherId !== undefined && teacherId !== null && teacherId !== ""
    ? parsePositiveId(teacherId, "teacherId")
    : undefined;
  const parsedClassId = classId !== undefined && classId !== null && classId !== ""
    ? parsePositiveId(classId, "classId")
    : undefined;
  let parsedStudentIds = [];
  if (studentIds !== undefined) {
    if (!Array.isArray(studentIds)) throw new Error("studentIds must be an array");
    parsedStudentIds = [...new Set(studentIds.map((id) => parsePositiveId(id, "studentIds")))];
  }

  return {
    title: String(title).trim(),
    subjectCode: String(subjectCode).trim(),
    classCode: String(finalClassCode),
    location: String(location).trim(),
    session,
    startTime: parsedStartTime,
    endTime: parsedEndTime,
    startDate: parsedStartDate,
    weekRanges: weekRanges === undefined ? null : weekRanges,
    teacherId: parsedTeacherId,
    studentIds: parsedStudentIds,
    classId: parsedClassId
  };
};

export const updateSubjectDto = (data) => {
  const allowed = ["title", "subjectCode", "classCode", "location", "session", "startTime", "endTime", "startDate", "weekRanges", "classId", "teacherId", "studentIds"];
  if (Object.keys(data).some((key) => !allowed.includes(key))) {
    throw new Error("Unsupported subject field");
  }

  const result = {};
  if (data.title !== undefined) {
    result.title = String(data.title).trim();
    if (!result.title) throw new Error("title is required");
  }
  if (data.subjectCode !== undefined) {
    result.subjectCode = String(data.subjectCode).trim();
    if (!result.subjectCode) throw new Error("subjectCode is required");
  }
  if (data.classCode !== undefined) {
    result.classCode = String(data.classCode).trim();
    if (!result.classCode) throw new Error("classCode is required");
  }
  if (data.location !== undefined) {
    result.location = String(data.location).trim();
    if (!result.location) throw new Error("location is required");
  }
  if (data.session !== undefined) {
    if (!["MORNING", "AFTERNOON", "EVENING"].includes(data.session)) throw new Error("Invalid session");
    result.session = data.session;
  }
  for (const field of ["startTime", "endTime", "startDate"]) {
    if (data[field] !== undefined) {
      const parsed = new Date(data[field]);
      if (Number.isNaN(parsed.getTime())) throw new Error(`Invalid ${field}`);
      result[field] = parsed;
    }
  }
  if (data.weekRanges !== undefined) result.weekRanges = data.weekRanges;
  if (result.startTime && result.endTime && result.endTime <= result.startTime) {
    throw new Error("endTime must be after startTime");
  }
  if (data.classId !== undefined) result.classId = data.classId === null ? null : parsePositiveId(data.classId, "classId");
  if (data.teacherId !== undefined) result.teacherId = data.teacherId === null ? null : parsePositiveId(data.teacherId, "teacherId");
  if (data.studentIds !== undefined) {
    if (!Array.isArray(data.studentIds)) throw new Error("studentIds must be an array");
    result.studentIds = [...new Set(data.studentIds.map((id) => parsePositiveId(id, "studentIds")))];
  }

  if (Object.keys(result).length === 0) throw new Error("No fields to update");
  return result;
};
