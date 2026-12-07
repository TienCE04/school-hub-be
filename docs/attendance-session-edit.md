# Sửa phiên điểm danh và xóa bài viết

## Sửa phiên

`PATCH /api/attendance/sessions/:sessionId` yêu cầu Bearer token của giảng viên sở hữu phiên hoặc admin.

Body ví dụ:

```json
{
  "startMode": "SCHEDULED",
  "startsAt": "2026-12-14T10:00:00+07:00",
  "expectedUpdatedAt": "2026-12-07T08:00:00.000Z",
  "config": {
    "durationMinutes": 20,
    "lateAfterMinutes": 5,
    "allowManualReview": true,
    "notifyTeacherBefore": true,
    "teacherReminderMinutes": 10
  }
}
```

Các field được bỏ qua giữ nguyên giá trị đã lưu. `expectedUpdatedAt` được đối chiếu với `updatedAt` trong API chi tiết phiên để tránh ghi đè form cũ. Chỉ cho sửa `DRAFT` hoặc `SCHEDULED` chưa đến giờ, chưa hết hạn và chưa có participant/record. Không cho chuyển lớp, môn, giảng viên hoặc thiết bị qua API này. Thời gian và thời lượng tiếp tục tuân theo lịch môn học. Khi đổi giờ, giờ mới cần cách hiện tại ít nhất 5 phút; có thể giữ nguyên giờ của phiên đã lên lịch để chỉnh cấu hình khi còn dưới 5 phút.

Cập nhật và ghi audit nằm trong cùng transaction, dùng chung khóa với thao tác bắt đầu/xóa phiên. Sau commit, backend phát `attendance_schedule_changed`, cập nhật scheduler và gửi FCM cấu hình mới qua `SESSION_CONFIG_UPDATED`.

Áp dụng migration `20261207140000_attendance_session_update` và sinh lại Prisma Client trước khi triển khai. Android mở form sửa từ biểu tượng thông tin trên màn hình phiên, điền cấu hình đã lưu và tải lại phiên sau khi lưu thành công.

## Xóa bài viết

Sinh viên được xóa bài của mình khi còn là thành viên ACTIVE của lớp. Giảng viên ACTIVE trong lớp được xóa bài của mình và bài do sinh viên đăng; không được xóa bài của giảng viên khác. Admin được xóa bài theo quyền quản trị.

Backend xóa bản ghi đính kèm, bình luận, bài nộp liên quan và bài viết trong cùng transaction; chỉ phát `post_deleted`/`assignment_deleted` sau khi xóa thành công. Android có hộp thoại xác nhận ở bảng tin và chi tiết bài viết.
