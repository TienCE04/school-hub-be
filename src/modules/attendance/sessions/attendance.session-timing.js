import { badRequest, formatVietnamDate, parseDateTime, VIETNAM_TIME_ZONE } from "../shared/attendance.service.shared.js";
import { getAttendanceWindow } from "./attendance.checkin-window.js";

const localTimeFormatter = new Intl.DateTimeFormat("en-GB", {
  timeZone: VIETNAM_TIME_ZONE,
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

const localDate = formatVietnamDate;
const localTime = (value) => localTimeFormatter.format(value);

const addWeeks = (dateText, weeks) => {
  const date = new Date(`${dateText}T12:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + weeks * 7);
  return date.toISOString().slice(0, 10);
};

const atLocalTime = (dateText, timeText) => new Date(`${dateText}T${timeText}:00+07:00`);

export const getSubjectLessonWindows = (subject) => {
  const semester = subject?.semester;
  const configuredRanges = subject?.weekRanges ?? semester?.weekRanges;
  if (!subject?.startDate || !subject.startTime || !subject.endTime || !Array.isArray(configuredRanges)) return [];

  const ranges = configuredRanges
    .filter((range) => Number.isInteger(range?.startWeek) && Number.isInteger(range?.endWeek))
    .sort((left, right) => left.startWeek - right.startWeek);
  if (!ranges.length) return [];

  const firstWeek = ranges[0].startWeek;
  const firstClassDate = localDate(subject.startDate);
  const semesterStart = localDate(semester.startDate);
  const semesterEnd = localDate(semester.endDate);
  const startClock = localTime(subject.startTime);
  const endClock = localTime(subject.endTime);
  if (endClock <= startClock) {
    throw badRequest("Khung giờ học trong ngày không hợp lệ (endTime phải sau startTime)");
  }
  const windows = [];

  for (const range of ranges) {
    for (let week = range.startWeek; week <= range.endWeek; week += 1) {
      const date = addWeeks(firstClassDate, week - firstWeek);
      if (date < semesterStart || date > semesterEnd) continue;

      const startsAt = atLocalTime(date, startClock);
      const endsAt = atLocalTime(date, endClock);
      if (localDate(endsAt) > semesterEnd) continue;
      windows.push({ week, startsAt, endsAt });
    }
  }
  return windows.sort((left, right) => left.startsAt - right.startsAt);
};

export const findSubjectLessonWindow = (subject, instant) =>
  getSubjectLessonWindows(subject).find((window) => instant >= window.startsAt && instant < window.endsAt) || null;

export const resolveSessionTiming = (startMode, rawStartsAt, durationMinutes, subject, now = new Date(), lateConfig = {}, minimumLeadMinutes = 5) => {
  if (!["MANUAL", "SCHEDULED"].includes(startMode)) {
    throw badRequest("startMode must be MANUAL or SCHEDULED");
  }
  const semesterEnd = subject?.semester?.endDate;
  if (!semesterEnd || semesterEnd <= now) throw badRequest("Thời gian môn học đã kết thúc");

  if (startMode === "MANUAL") {
    if (rawStartsAt == null || rawStartsAt === "") {
      throw badRequest("Vui lòng chọn buổi học cho phiên điểm danh thủ công");
    }
    const startsAt = parseDateTime(rawStartsAt, "startsAt");
    const selectedLesson = getSubjectLessonWindows(subject)
      .filter((window) => window.endsAt > now)
      .find((window) => startsAt >= window.startsAt && startsAt < window.endsAt);
    if (!selectedLesson) {
      throw badRequest("Buổi học đã chọn không nằm trong lịch sắp tới của học kỳ");
    }
    const hasCustomExpectedStart = startsAt.getTime() > selectedLesson.startsAt.getTime();
    if (hasCustomExpectedStart && startsAt.getTime() < now.getTime() + minimumLeadMinutes * 60_000) {
      throw badRequest(
        minimumLeadMinutes === 0
          ? "Thời gian bắt đầu dự kiến đã qua"
          : "Thời gian bắt đầu dự kiến phải cách hiện tại ít nhất 5 phút",
      );
    }
    const { onTimeEndsAt, expiresAt: manualWindowEnd } = getAttendanceWindow(startsAt, {
      ...lateConfig,
      durationMinutes,
    });
    if (onTimeEndsAt > selectedLesson.endsAt) {
      throw badRequest("Thời lượng điểm danh phải kết thúc trong buổi học đã chọn");
    }
    if (manualWindowEnd > selectedLesson.endsAt) {
      throw badRequest("Thời gian cho phép điểm danh muộn phải kết thúc trong buổi học đã chọn");
    }
    return { startsAt, expiresAt: semesterEnd };
  }

  const startsAt = parseDateTime(rawStartsAt, "startsAt");
  if (startsAt.getTime() < now.getTime() + minimumLeadMinutes * 60_000) {
    throw badRequest(minimumLeadMinutes === 0 ? "Thời gian bắt đầu đã qua" : "Thời gian bắt đầu phải cách hiện tại ít nhất 5 phút");
  }
  const lessonWindow = findSubjectLessonWindow(subject, startsAt);
  if (!lessonWindow) throw badRequest("Thời gian bắt đầu phải thuộc một buổi học của môn học");

  const { onTimeEndsAt, expiresAt } = getAttendanceWindow(startsAt, { ...lateConfig, durationMinutes });
  if (onTimeEndsAt > lessonWindow.endsAt) {
    throw badRequest("Thời lượng điểm danh phải kết thúc trong buổi học đã chọn");
  }
  if (expiresAt > lessonWindow.endsAt) {
    throw badRequest("Thời gian cho phép điểm danh muộn phải kết thúc trong buổi học đã chọn");
  }
  return { startsAt, expiresAt };
};
