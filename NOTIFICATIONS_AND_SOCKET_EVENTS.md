# Notification và Socket.IO — Backend hiện tại

Tài liệu này mô tả các event đang được khai báo/phát trong backend và các luồng thông báo FCM. Nguồn đối chiếu chính: src/realtime/events, src/realtime/gateway, src/modules/classes, src/modules/assignments, src/modules/messages, src/modules/attendance, src/modules/leave_requests và src/shared/utils/fcm.js.

## 1. Kết nối Socket.IO

Socket khởi tạo trong server.js. Client phải gửi access token khi handshake:

    io(url, { auth: { token: accessToken } })

Có thể gửi thay bằng header Authorization: Bearer <accessToken>. Token được xác thực bằng JWT trước khi socket kết nối. Socket.IO dùng Redis adapter nếu Redis được cấu hình.

Khi kết nối, server tự đưa socket vào các room:

| Room | Thành viên | Dùng cho |
|---|---|---|
| user:<userId> | Mọi socket đã xác thực của user | Thông báo cá nhân, chat, join-request, trạng thái điểm danh |
| class:<classId> | User là member của lớp theo quan hệ ClassMember | Feed lớp, thay đổi bài đăng/comment, join request và thành viên |
| attendance:<sessionId> | TEACHER/ADMIN được quyền xem phiên | Roster/record thay đổi realtime của phiên |

Để vào room phiên, client gửi attendance_session_join với { sessionId }. Chỉ TEACHER phụ trách phiên hoặc ADMIN được phép; acknowledgement có { ok, sessionId? }. Gửi attendance_session_leave với { sessionId } để rời room. Hành vi join/leave này được xử lý riêng, không dùng join_room/leave_room.

Payload event nghiệp vụ thường có envelope:

    {
      "type": "post",
      "event": "post_created",
      "data": {}
    }

Tên event trong Socket.IO cũng là giá trị event ở envelope. Một số event gửi payload trực tiếp khác envelope; xem từng nhóm bên dưới.

## 2. Danh mục Socket event đang phát

### Bài đăng, assignment và bình luận

| Event | Room/người nhận | Ý nghĩa và data chính |
|---|---|---|
| post_created, post_updated | class:<classId> | Bài ANNOUNCEMENT được tạo/sửa |
| assignment_created, assignment_updated | class:<classId> | Bài ASSIGNMENT được tạo/sửa |
| post_deleted, assignment_deleted | class:<classId> | Bài bị xóa; data có postId, assignmentId nếu là assignment, classId, classCode, action=deleted và type=DELETE_POST/DELETE_ASSIGNMENT |
| comment_added, comment_updated | class:<classId> | Bình luận được tạo/sửa |
| comment_deleted | class:<classId> | Bình luận bị xóa; data có commentId, postId, classId, classCode, action=deleted |

Payload tạo/sửa bài hoặc comment có thêm notificationId, notificationKind, action, postId, assignmentId/commentId tùy loại, classId/classCode/className, subjectName, actorId/actorName, authorId, avatar, postTitle/title, content/preview, attachmentCount, dueDate, createdAt và eventTime. Event comment có postContentPreview và postAuthorName để client biết bình luận thuộc bài nào. Các ID trong nhóm này thường được serialize thành string.

Sự kiện feed lớp được gửi đến room class. Với create/update, backend còn gửi notification_received tới từng member ACTIVE ngoại trừ người thực hiện; người đang online nhận socket, người offline nhận FCM. Xóa bài/comment chỉ phát event feed lớp, không tạo notification_received riêng.

### Nộp và chấm bài

| Event | Người nhận | Data chính |
|---|---|---|
| submission_created | Socket của tác giả assignment nếu đang online | submissionId, assignmentId, studentId, status, action=created |
| submission_graded | Socket của sinh viên nếu đang online | submissionId, assignmentId, grade, action=graded |

Cùng lúc, tác giả assignment nhận notificationKind=SUBMISSION với title “Bài nộp mới”; sinh viên nhận notificationKind=GRADE với title “Bài tập đã được chấm điểm”. Người nhận online nhận notification_received qua socket; nếu offline thì gửi FCM. Event submission được gửi cho socket người nhận online.

### Chat

| Event | Người nhận | Ý nghĩa |
|---|---|---|
| message_sent | User gửi tin, room user:<senderId> | Tin vừa được gửi |
| message_received | Các thành viên còn lại, room user:<userId> | Tin đến |
| message_edited | Tất cả thành viên hội thoại, từng user room | Nội dung tin được sửa |
| message_deleted | Tất cả thành viên hội thoại, từng user room | Tin được thu hồi |
| message_status_updated | Tất cả thành viên hội thoại, từng user room | Read receipt thay đổi |
| typing | Thành viên khác trong hội thoại, từng user room | Trạng thái đang nhập |

Data message dùng DTO chat: id, conversationId, senderId, sender, clientMessageId, revision, content, attachments, isEdited, isDeleted, createdAt, updatedAt, isRead và status. Thời gian chat là epoch milliseconds; revision là chuỗi số nguyên. Tin đã thu hồi có content rỗng, attachments rỗng và isDeleted=true.

Tin mới phát socket cho cả sender và recipients; FCM chỉ gửi cho recipients, không gửi cho sender. notificationId FCM là message:<messageId>. Edit, delete và read receipt không gửi FCM. clientMessageId giúp backend tránh tạo tin trùng khi app retry; phía app vẫn nên upsert theo message id/revision để xử lý event gửi lại hoặc đến khác thứ tự.

Event typing nhận từ client body { conversationId, isTyping }. Backend xác minh socket thuộc hội thoại rồi mới gửi tới thành viên còn lại; event bị giới hạn tần suất.

### Tham gia lớp

| Event | Room/người nhận | Data chính |
|---|---|---|
| class_join_requested | class:<classId> | classId, userId, action=requested |
| member_added | class:<classId> | classId, userId, action=member_added |
| class_join_approved | user:<userId> của sinh viên | classId, action=approved |
| class_join_rejected | user:<userId> của sinh viên | classId, action=rejected |

Đây là socket events, hiện không đi qua FCM notification.

### Điểm danh và lịch điểm danh

| Event | Room/người nhận | Ý nghĩa và data |
|---|---|---|
| attendance_schedule_changed | class:<classId> và user:<teacherId> | Báo client tải lại lịch nhắc/lịch phiên; data rỗng |
| attendance_records_changed | attendance:<sessionId> và user:<teacherId> | Báo client tải lại roster/record; data có sessionId, classId |
| session_config_changed | FCM tới sinh viên ACTIVE trong lớp có phiên SCHEDULED | Gửi cấu hình phiên để app cache; không phát Socket.IO trong emitter hiện tại |

attendance_session_join/attendance_session_leave là event đăng ký room chứ không phải event thông báo. Session config qua FCM có notificationKind=SESSION_CONFIG_UPDATED, sessionId/sessionCode/sessionStatus, class/subject, startsAt/expiresAt/updatedAt và config (BLE/face/late/offline/duration).

## 3. Danh mục notification_received và FCM

notification_received dùng envelope type=notification, event=notification_received. Data notification thường có id, notificationType, notificationKind, title, content, createdAt và các ID/ngữ cảnh liên quan. notificationType hiện dùng các nhóm University, Message, Post, Assignment, Attendance.

| Loại | notificationKind | Người nhận và kênh |
|---|---|---|
| Bài đăng mới/cập nhật | POST_CREATED, POST_UPDATED | Member ACTIVE khác tác giả; socket nếu online, FCM nếu offline |
| Assignment mới/cập nhật | ASSIGNMENT_CREATED, ASSIGNMENT_UPDATED | Member ACTIVE khác tác giả; socket nếu online, FCM nếu offline |
| Bình luận mới/cập nhật | COMMENT_ADDED, COMMENT_UPDATED | Member ACTIVE khác người bình luận; socket nếu online, FCM nếu offline |
| Bài được nộp | SUBMISSION | Tác giả assignment; socket nếu online, FCM nếu offline |
| Bài được chấm | GRADE | Sinh viên nộp bài; socket nếu online, FCM nếu offline |
| Có đơn xin nghỉ mới | LEAVE_REQUEST_CREATED | Giảng viên ACTIVE trong lớp; socket và FCM |
| Đơn xin nghỉ được xử lý | LEAVE_REQUEST_REVIEWED | Sinh viên gửi đơn; socket và FCM |
| Phiên điểm danh mở | SESSION_OPENED | Sinh viên trong snapshot participants ACTIVE; socket và FCM |
| Trạng thái điểm danh đổi | ATTENDANCE_STATUS_UPDATED | Sinh viên có record vừa được giảng viên cập nhật; socket và FCM |
| Cấu hình phiên đổi | SESSION_CONFIG_UPDATED | Sinh viên ACTIVE trong lớp; FCM data-only |

ID notification là khóa để app chống lưu/hiển thị trùng. Một số dạng hiện dùng:

- Post/comment: <event>:<entityId>:<eventTime>.
- Nộp bài: submission-<submissionId>-<timestamp>.
- Chấm bài: grade-<submissionId>-<timestamp>.
- Đơn xin nghỉ: leave-request:<requestId>:<status>:<updatedAt>.
- Mở phiên: attendance-open:<sessionId>.
- Sửa trạng thái điểm danh: attendance-status:<recordId>:<changedAt>:<status>.
- Cấu hình phiên: attendance-config:<sessionId>:<updatedAt>.

Riêng luồng bài đăng kiểm tra room user để chọn socket cho user online hoặc FCM cho user offline. Kiểm tra online dựa trên room map của adapter trong tiến trình hiện tại, vì vậy app vẫn nên deduplicate theo id. Luồng khác như leave request/session opened/status update gọi cả socket và FCM tới cùng recipient; app cần upsert/deduplicate theo id vì hai kênh có thể cùng giao một notification. Chat phát socket cho recipient và cũng có thể gửi FCM tới recipient; dùng message:<messageId> để loại trùng.

### Payload notification bài đăng và comment

Payload bài đăng có title, content/preview, postTitle, postId, classId/classCode/className, subjectName, actorName, attachmentCount, dueDate và notificationKind. Assignment có notificationType=Assignment; bài thường có Post.

Payload comment chứa content/preview là nội dung comment, cùng postContentPreview và postAuthorName để xác định bài gốc/tác giả. Với FCM, Android mapper hiện ưu tiên postContentPreview làm content hiển thị cho comment. Event comment vẫn mang nội dung comment trong payload Socket gốc.

### Payload điểm danh và đơn xin nghỉ

SESSION_OPENED có title, content, classId, classCode, sessionId, createdAt. Content được ghép từ tên/mã lớp, tên giảng viên, thời gian phiên và phòng nếu có.

ATTENDANCE_STATUS_UPDATED có title, content, classId, classCode, className, sessionId, recordId, status, createdAt. Nội dung nêu người sửa, ngày học, trạng thái mới và lý do.

LEAVE_REQUEST_CREATED/REVIEWED có classId, classCode, className và ngày. Khi tạo đơn, content có tên sinh viên và lý do; khi xử lý, content có reviewNote hoặc nội dung trạng thái mặc định.

## 4. FCM data payload trên Android

Backend gửi FCM dạng data-only, không có khối notification của Firebase. Android nhận data rồi tự lưu/hiển thị notification. Trước khi gửi, mapPayloadToAndroidData chuyển payload Socket tổng quát thành map phẳng:

- notificationId, type, title, content, createdAt và các field định tuyến có liên quan.
- Giá trị trong map FCM được chuyển thành string.
- title tối đa 160 ký tự, content tối đa 1.400 ký tự; payload được rút gọn nếu vượt ngân sách FCM.
- notificationType của socket được chuẩn hóa thành type Android: University, Message, Post, Assignment hoặc Attendance.
- Với Attendance/Assignment/Message, mapper có thể thêm classCode vào đầu content nếu content chưa có mã lớp. Post/comment giữ content riêng.
- Edit chat, read receipt và các event invalidation không được chuyển thành FCM notification.
- Firebase chưa cấu hình hoặc user chưa có device token thì backend bỏ qua gửi push. Token FCM không hợp lệ được dọn khỏi DeviceToken.

Vì FCM là data-only, khi app foreground hoặc background logic hiển thị đều do Android client quyết định. Socket event là cập nhật realtime; notification FCM là đường giao khi app không nhận socket hoặc theo chính sách riêng của emitter.

## 5. Event được khai báo nhưng không thấy emitter hiện tại

Các tên sau có trong SOCKET_EVENTS nhưng không được emitter hiện tại tham chiếu trong source: conversation_created, submission_updated, member_removed, join_room và leave_room. connect/disconnect là lifecycle của Socket.IO. Không nên chờ các event trên cho đến khi có code phát/xử lý tương ứng.

Socket.IO event đang phát theo code hiện tại: post_created/updated/deleted, assignment_created/updated/deleted, comment_added/updated/deleted, submission_created/graded, message_sent/received/edited/deleted/status_updated, typing, class_join_requested/approved/rejected, member_added, attendance_records_changed và attendance_schedule_changed. Ngoài danh sách này, notification_received và attendance_config/session_config_changed được phát ở các transport/flow mô tả phía trên.
