UPDATE "Semester"
SET
  "endDate" = ('2027-02-08 23:59:00+07:00'::timestamptz AT TIME ZONE 'UTC'),
  "totalWeeks" = 14,
  "weekRanges" = '[{"startWeek":1,"endWeek":14}]'::jsonb,
  "updatedAt" = CURRENT_TIMESTAMP
WHERE "semesterName" = '2026.1'
  AND "endDate" = ('2027-01-25 23:59:00+07:00'::timestamptz AT TIME ZONE 'UTC')
  AND "totalWeeks" = 12;
