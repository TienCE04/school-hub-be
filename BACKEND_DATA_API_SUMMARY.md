# School Hub Backend — Data & API hiện trạng

Tài liệu này là catalog theo source backend hiện tại. Base prefix: /api. Các path bên dưới được viết tương đối với prefix đó. Backend mount các module trong src/app.js; chưa có router Admin riêng và chưa có health route trong app hiện tại.

Chi tiết payload và quy tắc của các thao tác quản trị nằm trong ADMIN_CRUD_CHANGES.md.

## 1. Quy ước chung

- Các endpoint có Bearer yêu cầu Authorization: Bearer <accessToken>. Role hợp lệ: ADMIN, TEACHER, STUDENT.
- Đăng nhập/refresh là public; phần còn lại cần xác thực trừ khi bảng endpoint ghi khác.
- JSON body tối đa 2 MB ở Express parser. Upload media dùng multipart riêng.
- DateTime thường trả ISO string; API chat trả createdAt/updatedAt dạng epoch milliseconds.
- Attachment thường có name, url, mimeType, size. Một số DTO nhận URL string hoặc object.
- API chưa có một envelope response/error thống nhất. Hầu hết lỗi trả { message } hoặc { error }; attendance trả { error: { code, message }, message }.
- Các quyền trong bảng là quyền route. Service vẫn có thể kiểm tra membership, quyền sở hữu, trạng thái phiên và quan hệ lớp.
- Mật khẩu được hash ở database và không được trả trong các DTO public.

## 2. Prisma data model

Prisma datasource là PostgreSQL. Dưới đây là toàn bộ model trong prisma/schema.prisma; danh sách field nêu các field nghiệp vụ chính, ngoài ra nhiều model có id/timestamps và relation fields.

### Tài khoản, lớp, học tập

| Model | Dữ liệu chính và liên hệ |
|---|---|
| User | name, email unique, studentCode unique nullable, password hash, avatar, role; liên hệ profile, refresh tokens, FCM tokens, lớp/môn, posts/comments/messages, assignments/submissions, leave requests, attendance |
| Profile | phone, birthDate, story, emailPersonal, nameSchool, nameClass, major, department, title; 1–1 với User |
| RefreshToken | token unique, userId, expiresAt |
| PasswordResetToken | tokenHash unique, userId, expiresAt, usedAt; token khôi phục mật khẩu dùng một lần |
| DeviceToken | FCM token unique, userId |
| Class | semesterId nullable, name, description, code unique; có members, join requests, posts, subject, files, leave requests và attendance sessions |
| ClassMember | userId, classId, joinedAt, status; unique userId + classId |
| ClassJoinRequest | userId, classId, status, timestamps; unique userId + classId |
| Post | title, content, type, dueDate, authorId, classId |
| Comment | content, postId, authorId |
| Submission | submittedAt, grade, feedback, status, postId, studentId; unique studentId + postId |
| Attachment | name, url, mimeType, size; có thể tham chiếu post, comment, submission hoặc message |

### Lịch học

| Model | Dữ liệu chính và liên hệ |
|---|---|
| Semester | semesterName, startDate, endDate, totalWeeks, weekRanges JSON; có Classes và Subjects |
| Subject | title, subjectCode, classCode, location, startTime, endTime, startDate, weekRanges JSON nullable, classId unique nullable, semesterId, session; có SubjectMembers và attendance sessions |
| SubjectMember | userId, subjectId, joinedAt; unique userId + subjectId |

weekRanges của Semester là các khoảng tuần học. Subject.weekRanges có thể null để dùng quy tắc tuần của kỳ. classId liên kết lịch với lớp thực tế.

### Chat và lưu trữ

| Model | Dữ liệu chính và liên hệ |
|---|---|
| Conversation | name, avatar, type, privateKey unique nullable |
| Participant | userId, conversationId, lastReadAt, lastReadMessageId; unique userId + conversationId |
| Message | clientMessageId nullable, revision unique, content, isEdited, isDeleted, senderId, conversationId; unique senderId + clientMessageId |
| DriveFile | name, url, mimeType, size, isShared, ownerId, classId nullable |
| LeaveRequest | studentId, classId, date, reason, evidence, status, reviewer, review time/note; có thể liên kết AttendanceRecord |

### Điểm danh, BLE và khuôn mặt

Các bảng điểm danh đã có API REST đang mount tại /api/attendance.

| Model | Mục đích |
|---|---|
| AttendanceDevice | Thiết bị do giảng viên đăng ký; deviceKey, owner, type/status, secretHash, lastSeenAt |
| AttendanceSession | Phiên theo lớp/môn/giảng viên/thiết bị; sessionCode, attendanceDate, startsAt, expiresAt, endedAt, status |
| AttendanceSessionConfig | requireBle, requireFace, liveness, allowLate, allowManualReview, allowOfflineAttempt, lateAfterMinutes, durationMinutes, ngưỡng BLE và thời hạn attempt/challenge |
| AttendanceSessionParticipant | Snapshot sinh viên trong phiên, classMemberId và thông tin tên/mã SV tại lúc tạo |
| AttendanceRecord | Kết quả một sinh viên trong phiên; status, verificationStatus, source, attemptedAt, checkedInAt, score, review, leaveRequest |
| AttendanceAttempt | clientAttemptId unique, trạng thái sync/verification, timestamp client/server, device/network/location/error |
| AttendanceBleEvidence | Mã thiết bị/phiên quảng bá, token fingerprint, RSSI, số lần/thời gian scan, trạng thái |
| AttendanceFaceVerification | challenge, model/version, embedding dimension, similarity/liveness/quality score, evidence, trạng thái |
| AttendanceSessionChallenge | BLE token hoặc face challenge, gắn với phiên/lần thử và thời gian hết hạn/tiêu thụ |
| FaceProfile | Consent/trạng thái đăng ký khuôn mặt theo User |
| FaceEmbeddingSample | Mẫu embedding mã hóa/metadata, model/version, quality, góc mặt, nguồn và active flag |
| AttendanceReview | Lịch sử quyết định của người duyệt và ghi chú |
| AttendanceAuditLog | Hành động audit, actor/session/entity và metadata |

### Enum

- Role: ADMIN, TEACHER, STUDENT.
- PostType: ANNOUNCEMENT, ASSIGNMENT.
- SubmissionStatus: PENDING, SUBMITTED, LATE, GRADED.
- JoinRequestStatus: PENDING, APPROVED, REJECTED.
- ConversationType: PRIVATE, GROUP.
- SessionType: MORNING, AFTERNOON, EVENING.
- LeaveRequestStatus: PENDING, APPROVED, REJECTED.
- AttendanceDeviceType: TEACHER_PHONE, ESP32; AttendanceDeviceStatus: PENDING, ACTIVE, REVOKED, OFFLINE.
- AttendanceSessionStatus: DRAFT, SCHEDULED, ACTIVE, ENDED, CANCELLED.
- AttendanceStatus: PENDING, PRESENT, LATE, ABSENT, EXCUSED, REVIEW, REJECTED.
- AttendanceVerificationStatus: NOT_STARTED, VERIFYING, VERIFIED, REVIEW_REQUIRED, REJECTED.
- AttendanceRecordSource: ONLINE, OFFLINE, MANUAL.
- AttendanceAttemptStatus: PENDING_SYNC, RECEIVED, VERIFYING, VERIFIED, PENDING_REVIEW, REJECTED, EXPIRED.
- AttendanceEvidenceStatus: PENDING, VERIFIED, FAILED, REVIEW_REQUIRED.
- AttendanceChallengeType: BLINK, SMILE, TURN_LEFT, TURN_RIGHT, NOD, CAPTURE.
- FaceProfileStatus: NOT_ENROLLED, PENDING, ACTIVE, SUSPENDED.
- AttendanceReviewDecision: APPROVE, REJECT, MARK_PRESENT, MARK_ABSENT, MARK_EXCUSED.
- ClassMemberStatus: ACTIVE, LEFT, SUSPENDED; AttendanceParticipantStatus: ACTIVE, REMOVED.
- AttendanceSessionChallengeType: BLE_TOKEN, FACE_CHALLENGE.
- AttendanceAuditAction: CREATE_SESSION, UPDATE_SESSION, DELETE_SESSION, START_SESSION, STOP_SESSION, FINALIZE_SESSION, CREATE_ATTEMPT, CANCEL_ATTEMPT, REVIEW_RECORD, MANUAL_UPDATE_RECORD, PAIR_DEVICE, REVOKE_DEVICE, ENROLL_FACE, SUSPEND_FACE_PROFILE.

## 3. REST API catalog

### Auth — /api/auth

| Method + path | Quyền | Input và kết quả |
|---|---|---|
| POST /login | Public | { email, password }; accessToken, refreshToken, expiresIn và user |
| POST /refresh | Public | { refreshToken }; token mới được rotate, trả accessToken, refreshToken, expiresIn |
| POST /forgot-password | Public | { email }; phản hồi chung, giới hạn 5 lần/15 phút/IP; hướng dẫn reset nếu email tồn tại |
| POST /reset-password | Public | { token, newPassword }; token hết hạn sau 30 phút, dùng một lần; đổi mật khẩu và thu hồi refresh token |
| POST /register | ADMIN | Tạo user theo register DTO; HTTP 201, không trả password |
| POST /change-password | Bearer | { oldPassword, newPassword }; kiểm tra mật khẩu cũ |
| POST /logout | Bearer | { refreshToken }; thu hồi refresh token tương ứng |

### Profile — /api/profile

| Method + path | Quyền | Input và kết quả |
|---|---|---|
| GET /me | Bearer | Profile hiện tại; nếu chưa có sẽ trả cấu trúc field profile rỗng |
| PATCH /me | Bearer | Upsert các field phone, birthDate, story, emailPersonal, nameSchool, nameClass, major, department, title |

### Users — /api/users

| Method + path | Quyền | Input và kết quả |
|---|---|---|
| GET /search?query=... | Bearer | Tìm tên/email/studentCode; tối đa 20 user public fields |
| POST /fcm-token | Bearer | { token }; lưu hoặc chuyển token sang user hiện tại |
| DELETE /fcm-token?token=... | Bearer | Xóa FCM token thuộc user hiện tại |
| GET / | ADMIN | page, limit, role, search; { users, total, page, limit, totalPages } |
| POST / | ADMIN | Tạo tài khoản và profile tùy chọn |
| GET /:id | ADMIN | Chi tiết user và profile, không có password |
| PUT /:id | ADMIN | Cập nhật thông tin tài khoản/profile |
| POST /:id/reset-password | ADMIN | { newPassword }; tối thiểu 6 ký tự, thu hồi refresh token |
| DELETE /:id | ADMIN | Xóa user nếu không vi phạm tự xóa/admin cuối cùng/FK |

### Schedule — /api/schedule

| Method + path | Quyền | Input và kết quả |
|---|---|---|
| GET / | Bearer | Mảng semester có subjectCount |
| GET /my?semesterId=... | Bearer | Lịch semester của user; nếu bỏ semesterId dùng kỳ đầu tiên theo danh sách |
| POST / | ADMIN | Tạo semester; semesterName, startDate, totalWeeks bắt buộc; endDate tự tính |
| PUT /semesters/:id | ADMIN | Cập nhật semester, kiểm tra ranges với subjects |
| DELETE /semesters/:id | ADMIN | Chỉ xóa kỳ chưa có subjects/classes |
| GET /semesters/:semesterId/subjects | ADMIN | Danh sách Subject có teacher, students và class |
| POST /semesters/:semesterId/import | ADMIN | { rows: [...] }; nhập lịch, tối đa 2.000 dòng |
| POST /:semesterId/subjects | ADMIN | Tạo Subject, liên kết/tạo lớp và roster |
| PUT /subjects/:id | ADMIN | Cập nhật Subject, teacher/students/class association |
| DELETE /subjects/:id | ADMIN | Xóa Subject và SubjectMembers; lớp không bị xóa |

GET /my trả fields semester, weekRanges và danh sách subjects gồm subjectCode, classCode, classId, giờ học, ngày bắt đầu, weekRanges, session, location và số thành viên. Import gom các dòng lịch theo lớp/khung giờ; cần studentCode, subjectCode, classCode, title, startDate, startTime, endTime; teacherEmail/location/session là tùy chọn tương ứng. Tạo/sửa lịch kiểm tra tuần học và xung đột lịch giảng viên.

### Classes, posts, comments — /api/classes

| Method + path | Quyền route | Input và kết quả |
|---|---|---|
| GET /admin/all | ADMIN | page, limit, search; danh sách quản trị lớp |
| GET /:id/members/manage | ADMIN | page, limit, search; danh sách thành viên trang hóa |
| GET /:id/members/candidates | ADMIN | search; sinh viên chưa ở lớp, tối đa 15 |
| PUT /:id | TEACHER/ADMIN | Sửa lớp; teacher chỉ sửa lớp mình phụ trách và không đổi teacherId |
| DELETE /:id | ADMIN | Xóa lớp nếu không có phiên điểm danh |
| POST /:id/members/manage | ADMIN | Thêm/xóa member đơn lẻ hoặc batch |
| GET /by-semester/:semesterId | STUDENT | Các lớp ACTIVE của sinh viên trong kỳ |
| GET / | Bearer | Lớp user tham gia; query semesterId? |
| POST /join | Bearer | { code }; yêu cầu tham gia lớp |
| GET /:classCode/posts | Bearer + thành viên | page, limit; trang posts và commentCount |
| GET /:classCode | Bearer + thành viên | Chi tiết lớp và posts |
| GET /:classCode/members/page | Bearer + thành viên | Trang roster, search/page/limit |
| GET /:classCode/members | Bearer + thành viên | Danh sách thành viên |
| GET /:classCode/join-requests | TEACHER/ADMIN | Danh sách yêu cầu; service kiểm tra quyền lớp |
| POST /:classCode/join-requests/:requestId/handle | TEACHER/ADMIN | { status: APPROVED or REJECTED } |
| POST / | TEACHER/ADMIN | Tạo lớp; code tùy chọn, có thể liên kết lịch phù hợp |
| POST /posts | TEACHER/STUDENT/ADMIN | Tạo announcement hoặc assignment; classCode trong payload |
| GET /posts/:postId | Bearer + thành viên | Chi tiết post, author, attachments, comments |
| PUT /posts/:postId | TEACHER/STUDENT/ADMIN | Tác giả hoặc ADMIN; không đổi type post |
| DELETE /posts/:postId | TEACHER/STUDENT/ADMIN | Tác giả hoặc ADMIN |
| POST /posts/:postId/comments | Bearer + thành viên | Tạo comment; content hoặc attachment |
| PUT /posts/:postId/comments/:commentId | Bearer + thành viên | Sửa comment của chính mình hoặc ADMIN |
| DELETE /posts/:postId/comments/:commentId | Bearer + thành viên | Xóa comment của chính mình hoặc ADMIN |
| GET /:classCode/posts/:postId/stats | TEACHER/ADMIN | Thống kê assignment; teacher phải phụ trách lớp |
| GET /:classCode/assignments | Bearer + thành viên | page/limit; assignments trong lớp |

Post type là ANNOUNCEMENT hoặc ASSIGNMENT; assignment yêu cầu dueDate và chỉ teacher/admin được tạo/cập nhật. Các thao tác post/comment phát Socket.IO events và notification theo implementation.

### Assignments — /api/assignments

| Method + path | Quyền | Input và kết quả |
|---|---|---|
| POST / | TEACHER/ADMIN | Tạo assignment: title, content, classCode, dueDate, attachments? |
| GET /my-tasks | STUDENT | { upcoming, pastDue, submitted } |
| GET /my-submissions | STUDENT | Danh sách assignment và submission hiện tại |
| GET /:id/student-detail | STUDENT | Chi tiết assignment và submission của sinh viên hiện tại |
| GET /:id/teacher-detail | TEACHER/ADMIN | Assignment, thống kê và submissions; kiểm tra quyền lớp trong service |
| POST /:id/submit | STUDENT | { attachments: [...] }; yêu cầu file đính kèm |
| POST /submissions/:id/grade | TEACHER/ADMIN | { grade, feedback? }; grade từ 0 đến 10 |

### Messages — /api/messages

| Method + path | Quyền | Input và kết quả |
|---|---|---|
| GET /conversations?skip=0&take=30 | Bearer | Hội thoại của user, thông tin lastMessage/unread |
| GET /conversations/private?receiverId=... | Bearer | Lấy hoặc tạo hội thoại riêng; trả conversationId |
| GET /conversations/:id | Thành viên hội thoại | Chi tiết hội thoại |
| GET /conversations/:id/messages?limit=30&before=...&beforeId=...&after=... | Thành viên hội thoại | Trang message; after đồng bộ update, before/beforeId lấy lịch sử |
| GET /conversations/:id/changes?afterRevision=0&limit=100 | Thành viên hội thoại | { messages, cursor, hasMore } |
| PUT /conversations/:id/read | Thành viên hội thoại | { throughMessageId? }; cập nhật read receipt |
| POST /messages | TEACHER/STUDENT | conversationId hoặc receiverId, content, attachments?, clientMessageId? |
| PATCH /messages/:id | Bearer; chủ tin nhắn | { content }; sửa tin |
| DELETE /messages/:id | Bearer; chủ tin nhắn | Thu hồi tin, đánh dấu isDeleted và dọn attachment |

Chat giới hạn limit 1–100, attachments tối đa 5; tin nhắn có clientMessageId để chống tạo trùng khi retry. DTO có revision tăng dần để đồng bộ thay đổi. Tin bị thu hồi được giữ tombstone isDeleted.

### Drive — /api/drive

Tất cả route yêu cầu Bearer.

| Method + path | Input và kết quả |
|---|---|
| GET /usage | Dung lượng cá nhân/shared đã dùng và mức tối đa 2 GiB/5 GiB |
| POST /upload | Tạo metadata file từ name, url, mimeType, size, isShared, classId? |
| GET /personal | File cá nhân của user |
| GET /class/:classId | File chia sẻ theo lớp |
| DELETE /:id | Chủ file mới được xóa; trả HTTP 204 |

### Leave requests — /api/leave-requests

| Method + path | Quyền | Input và kết quả |
|---|---|---|
| POST / | STUDENT | { classId, date, reason, evidence? }; tạo đơn |
| GET /my-requests | Bearer | Đơn của user hiện tại |
| GET /class/:classId | TEACHER/ADMIN | Đơn trong lớp; service xác minh quyền lớp |
| PATCH /:id/status | TEACHER/ADMIN | { status, note? }; cập nhật và notify |
| GET /statistics/my | Bearer | Tổng số đơn theo trạng thái |
| GET /statistics/class/:classId | TEACHER/ADMIN | Thống kê đơn trong lớp |

status nhận PENDING, APPROVED hoặc REJECTED. Duyệt đơn có thể cập nhật record điểm danh liên quan.

### Media — /api/media

| Method + path | Quyền | Input và kết quả |
|---|---|---|
| POST /upload | Bearer | multipart/form-data field files, tối đa 5 file; trả mảng { name, url, mimeType, size } |

Upload media đi qua Cloudinary; các URL trả về được gắn vào post/comment/assignment/message sau đó.

### Attendance — /api/attendance

Tất cả route cần Bearer và chạy ensureAttendanceExpiry trước handler.

| Method + path | Quyền | Input và kết quả |
|---|---|---|
| GET /my/reminder-schedule | TEACHER/STUDENT | Lịch nhắc điểm danh liên quan user |
| GET /my/class-reminder-schedule | TEACHER/STUDENT | Lịch nhắc theo lớp của user |
| GET /my/session-configs | TEACHER/STUDENT | Config các phiên liên quan user |
| GET /my/sessions | STUDENT | Danh sách phiên điểm danh của sinh viên; hỗ trợ query service |
| GET /my/sessions/:sessionId | STUDENT | Chi tiết phiên/record của sinh viên |
| GET /my/face-profile | STUDENT | Trạng thái hồ sơ khuôn mặt |
| POST /my/face-profile/consent | STUDENT | Ghi nhận đồng ý xử lý khuôn mặt |
| POST /my/face-profile/enrollment | STUDENT | Đăng ký/cập nhật mẫu khuôn mặt |
| DELETE /my/face-profile/consent | STUDENT | Thu hồi consent và hồ sơ theo service |
| POST /sessions/:sessionId/attempts | STUDENT | Tạo attempt check-in; nhận clientAttemptId và dữ liệu attempt theo DTO |
| POST /sessions/:sessionId/my/relay-beacon | STUDENT | Tạo relay beacon cho phiên đang mở |
| DELETE /sessions/:sessionId/my/relay-beacon | STUDENT | Thu hồi relay beacon của sinh viên |
| DELETE /attempts/:attemptId | STUDENT sở hữu attempt | Hủy attempt |
| POST /attempts/:attemptId/ble-evidence | STUDENT sở hữu attempt | Gửi kết quả scan BLE; server kiểm tra token, device/session và cấu hình |
| POST /attempts/:attemptId/evidence | STUDENT sở hữu attempt | Gửi face challenge result và embedding; backend so khớp/chốt kết quả |
| POST /devices/register | TEACHER | Đăng ký thiết bị giảng viên |
| GET /my/devices | TEACHER | Thiết bị của giảng viên hiện tại |
| DELETE /devices/:deviceId | TEACHER owner/ADMIN | Thu hồi thiết bị |
| GET /classes/:classId/lesson-options | TEACHER | Các buổi học có thể lập phiên; query subjectId?, allWeeks? |
| GET /classes/:classId/sessions | TEACHER/ADMIN | Danh sách phiên lớp; query from?, to? |
| GET /classes/:classId/students | TEACHER/ADMIN | Thống kê điểm danh theo sinh viên |
| GET /classes/:classId/students/:studentId/records | TEACHER/ADMIN | Lịch sử điểm danh của sinh viên trong lớp |
| POST /classes/:classId/sessions | TEACHER | Tạo phiên; subjectId?, startMode, startsAt?, deviceId, config |
| GET /sessions/:sessionId | TEACHER/ADMIN | Chi tiết phiên |
| PATCH /sessions/:sessionId | TEACHER sở hữu phiên/ADMIN | { startMode?, startsAt?, config?, expectedUpdatedAt? }; chỉ phiên chưa bắt đầu, chưa có dữ liệu; cập nhật phiên, đồng bộ lịch và gửi cấu hình mới tới sinh viên |
| GET /sessions/:sessionId/records | TEACHER/ADMIN | Roster và record; query status?, page?, limit? |
| PATCH /records/:recordId/review | TEACHER/ADMIN | Quyết định duyệt record và note |
| PATCH /records/:recordId/manual-check-in | TEACHER/ADMIN | Điểm danh thủ công |
| PATCH /records/:recordId/status | TEACHER/ADMIN | Sửa trạng thái record |
| POST /sessions/:sessionId/start | TEACHER/ADMIN | Bắt đầu phiên, snapshot roster và tạo record PENDING |
| POST /sessions/:sessionId/ble-token | TEACHER/ADMIN | Quay vòng BLE token |
| POST /sessions/:sessionId/end | TEACHER/ADMIN | Kết thúc phiên/finalize record còn pending |
| DELETE /sessions/:sessionId | TEACHER/ADMIN | Xóa phiên theo điều kiện lifecycle của service |

Config phiên chấp nhận durationMinutes 15 hoặc 20; lateAfterMinutes trong khoảng 0–240; cấu hình thời lượng và allowLate quyết định cửa sổ chấm đúng giờ/muộn. Cửa sổ đúng giờ kéo dài durationMinutes tính từ startsAt; nếu bật muộn thì cộng lateAfterMinutes vào expiresAt. Kết quả dùng thời điểm attempt do server ghi nhận.

Face verification hiện cho tối đa 11 ảnh: 5 lần tự chụp ở vòng đầu, 5 lần tự chụp ở vòng thứ hai và 1 lần tự chụp cuối. Khi chưa đạt ngưỡng backend trả trạng thái/challenge tiếp theo; ảnh cuối không đạt thì chốt REVIEW nếu phiên cho phép review, nếu không sẽ REJECTED. Kết quả và ngưỡng thực tế phụ thuộc cấu hình face verification của deployment; không nên giả định endpoint sẽ xác thực được nếu thiếu model/threshold được cấu hình.

## 4. Socket.IO realtime

Socket.IO được khởi tạo tại server.js, yêu cầu token ở handshake auth.token hoặc header Authorization; kết nối được đưa vào room user:<id> và class:<id>. Payload event theo dạng { type, event, data }. Event names trong source:

- Bài đăng: post_created, post_updated, post_deleted.
- Assignment/submission: assignment_created, assignment_updated, assignment_deleted, submission_created, submission_updated, submission_graded.
- Bình luận: comment_added, comment_updated, comment_deleted.
- Chat: message_received, message_sent, message_edited, message_deleted, message_status_updated, conversation_created, typing.
- Lớp: class_join_requested, class_join_approved, class_join_rejected, member_added, member_removed.
- Điểm danh/thông báo: attendance_records_changed, notification_received.

## 5. Hành vi chưa có trong API mount hiện tại

- Không có endpoint health/status được mount từ src/app.js.
- Không có router Admin riêng; CRUD admin nằm trong Users, Classes, Schedule và Auth.
- Socket.IO có event realtime, nhưng không phải REST endpoint.
- Backend app hiện mount auth, profile, assignments, classes, schedule, messages, drive, users, leave-requests, media và attendance.
