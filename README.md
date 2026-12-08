# school-hub

## Chạy backend để app dùng qua Wi-Fi

1. Khởi động PostgreSQL và Redis theo cấu hình dự án.
   Sau khi cập nhật `prisma/schema.prisma`, cần áp dụng các migration còn thiếu vào đúng database trước khi chạy server. `npm run dev` và `npm start` tự sinh lại Prisma Client; bước này không thay đổi schema database.
2. Chạy backend bằng `npm run dev` (hoặc `npm start`). Mặc định server lắng nghe trên `0.0.0.0:3000` để thiết bị trong cùng mạng LAN truy cập. Có thể đổi bằng biến `HOST` và `PORT`.
3. Trên máy Windows chạy backend, dùng `ipconfig` để tìm địa chỉ IPv4 của card Wi-Fi, ví dụ `192.168.1.20`.
4. Điện thoại và máy tính chạy backend cần ở cùng mạng LAN (máy tính có thể dùng Ethernet, điện thoại dùng Wi-Fi). App Android phải được build với URL `http://192.168.1.20:3000` (xem hướng dẫn trong README của app).

Nếu điện thoại không kết nối được, kiểm tra Windows Firewall cho phép Node.js nhận kết nối trên cổng TCP 3000 trong mạng Private. Không mở cổng này ra Internet.

Sao chép `.env.example` thành `.env` và điền các biến môi trường cần thiết. `HOST=0.0.0.0` và `PORT=3000` là cấu hình mặc định cho truy cập qua Wi-Fi.

Để bật chức năng quên mật khẩu, cấu hình Resend và URL trang đặt lại theo hướng dẫn tại [docs/password-recovery.md](docs/password-recovery.md), rồi áp dụng migration trước khi khởi động backend.

## Seed demo từ database hiện tại

`seed_demo.js` đọc dữ liệu từ `prisma/seed-data/demo.snapshot.json`. Snapshot được
đọc từ database ngày 28/11/2026, gồm 8 tài khoản (1 admin, 2 giảng viên, 5 sinh viên), 6 lớp, 6 môn học, 7 phiên điểm
danh và 15 bản ghi điểm danh, cùng các thành viên, bài đăng, bình luận và lịch sử
liên quan. Học kỳ `2026.1` bắt đầu ngày 01/11/2026 và kết thúc ngày 08/02/2027 lúc
23:59 (giờ Việt Nam), có 14 tuần. ID và thời gian gốc được giữ nguyên; timestamp
trong JSON dùng UTC, nên `2027-02-08 16:59:00` tương ứng `23:59` tại Việt Nam.

Kiểm tra nội dung snapshot mà không kết nối database:

```powershell
npm run seed:demo:check
```

Để xuất lại dữ liệu từ database đang được cấu hình trong `DATABASE_URL`:

```powershell
npm run seed:demo:export
```

Lệnh export chỉ đọc database và thay thế file snapshot. Export dùng một
transaction REPEATABLE READ để dữ liệu giữa các bảng nhất quán. Mật khẩu gốc,
refresh token và FCM token không được lưu vào snapshot.
Snapshot bao gồm cả 3 mẫu khuôn mặt **đã mã hóa** của 1 hồ sơ, giữ nguyên ID,
model, trạng thái đăng ký, thông tin đồng ý và thời hạn lưu trữ trong database.
Các tài khoản khi seed sẽ dùng mật khẩu demo;
challenge được đánh dấu đã sử dụng, secret thiết bị và tọa độ chính xác được xóa
khỏi bản demo. Kết quả điểm danh lịch sử và quan hệ giữa các bản ghi được giữ.

Để sử dụng lại các mẫu khuôn mặt, `ATTENDANCE_FACE_ENCRYPTION_KEY_BASE64` trong
`.env` hoặc Environment của Render phải giữ **đúng giá trị đã dùng trên database
nguồn**. Snapshot chỉ chứa fingerprint của khóa, không chứa khóa hoặc vector
khuôn mặt ở dạng rõ. Export và seed đều kiểm tra giải mã; seed dừng trước khi thay
thế dữ liệu nếu khóa thiếu hoặc không khớp. Khi dựng lại database, cần giữ lại cấu
hình khóa này.

Để khôi phục snapshot vào **database demo** tên `school_hub_db`, trước hết áp dụng
schema và migration cần thiết, kiểm tra lại `DATABASE_URL`, rồi chạy:

```powershell
$env:SCHOOL_HUB_RESET_CONFIRM = 'school_hub_db'
try {
    npm run seed:demo
} finally {
    Remove-Item Env:SCHOOL_HUB_RESET_CONFIRM
}
```

**Lệnh seed thay thế toàn bộ dữ liệu ứng dụng trong database đích.** Bảng
`_prisma_migrations` được giữ nguyên. Seed kiểm tra tên database, bảng và cột trước
khi ghi, thực hiện trong transaction và cập nhật sequence để ID mới không trùng
ID đã khôi phục. Không chạy seed chỉ để cập nhật học kỳ trên database đang dùng;
migration `20261128120000_extend_2026_1_semester_two_weeks` dành cho thay đổi đó.

Mật khẩu mặc định của 8 tài khoản là `SchoolHub@2026`; có thể đặt
`SCHOOL_HUB_DEMO_PASSWORD` để dùng mật khẩu demo khác. Nếu database demo có tên
khác (ví dụ trên Render), đặt cả `SCHOOL_HUB_SEED_DATABASE` và
`SCHOOL_HUB_RESET_CONFIRM` bằng đúng tên database đích; `DATABASE_URL` phải trỏ
tới database đó.

## Tài khoản admin và web quản lý

Seed demo có admin tại email `admin@schoolhub.local`. Nếu đặt `SCHOOL_HUB_ADMIN_PASSWORD`, admin dùng mật khẩu riêng đó; nếu không, admin dùng mật khẩu demo chung. Seed chỉ dùng khi cần dựng lại toàn bộ dữ liệu demo.

Để thêm admin vào database đã có dữ liệu, dùng `npm run admin:create`. Lệnh chỉ thêm tài khoản khi email chưa tồn tại, không reset database và không đổi mật khẩu tài khoản đã có. Có thể đặt `SCHOOL_HUB_ADMIN_EMAIL`, `SCHOOL_HUB_ADMIN_NAME`, `SCHOOL_HUB_ADMIN_PASSWORD` trước khi chạy. Nếu không đặt mật khẩu, chương trình sinh ngẫu nhiên và lưu vào `.admin-credentials.local.json` được Git bỏ qua.

Để chọn một file kết nối riêng thay vì `.env`, lưu đầy đủ `DATABASE_URL=postgresql://…` trong `.env.render.local`, rồi chạy:

```powershell
node scripts/create-admin.mjs --env-file=.env.render.local
```

Không thêm file kết nối hoặc thông tin đăng nhập local vào Git. Admin đã tạo trực tiếp trên Render có mật khẩu ngẫu nhiên riêng; chạy lại seed sẽ thay mật khẩu theo cấu hình seed ở trên.

Các sửa lỗi web cần backend mới: xóa tài khoản sẽ xóa refresh token trong cùng transaction, đặt lại mật khẩu thu hồi refresh token cũ, đổi giảng viên của lớp cập nhật cả môn học liên kết. Không cần thay đổi schema/migration cho các sửa lỗi này.

## Tuần học riêng theo môn

Khi admin tạo hoặc sửa học kỳ, `endDate` được tính từ `startDate` và `totalWeeks`: tính đủ từng tuần 7 ngày, rồi kết thúc vào Chủ nhật cùng ngày hoặc kế tiếp lúc 23:59:59.999 giờ Việt Nam. API tự tính ngày này ngay cả khi request cũ còn gửi `endDate`; không cần migration mới. Các khoảng `weekRanges` phải tăng dần, không trùng và nằm trong `1-totalWeeks`.

Admin có thể nhập `weekRanges` khi tạo hoặc sửa môn, ví dụ `[{"startWeek":1,"endWeek":4},{"startWeek":7,"endWeek":10}]`. Nếu không nhập (giá trị SQL NULL), môn dùng `weekRanges` của học kỳ như trước. Khoảng riêng thay thế khoảng chung, được giới hạn từ tuần 1 đến `totalWeeks` của học kỳ, tăng dần và không trùng; ngày học đầu tiên của môn phải nằm trong tuần đầu đã chọn. Các ngày thực tế vẫn không vượt ngày kết thúc học kỳ. Trang web admin nhận dạng ngắn `1-4, 7-10` và chuyển thành JSON cho API.

Ngày học đầu tiên luôn phải thuộc học kỳ, kể cả khi môn dùng tuần chung. Khi gán giảng viên lúc tạo/sửa môn, nhập CSV hoặc đổi giảng viên của lớp, backend so các buổi học thực tế và từ chối lịch chồng giờ; các môn học khác tuần hoặc có giờ nối tiếp vẫn được phép. Thay đổi này không cần migration mới.

Áp dụng migration `20261129120000_subject_week_ranges` vào database trước khi deploy backend mới. Snapshot demo đã được bổ sung cột mới với NULL cho các môn cũ; không cần seed lại database đang dùng. Lịch giảng web, lựa chọn buổi điểm danh, nhắc lịch và tổng buổi của lớp đọc khoảng tuần riêng; các môn cũ giữ lịch theo học kỳ.

## Chỉnh sửa trạng thái điểm danh trên web

`PATCH /api/attendance/records/:recordId/status` nhận `status` (PRESENT, LATE, ABSENT, EXCUSED), `note` (1–500 ký tự), `expectedStatus` và `expectedUpdatedAt` lấy từ API bảng điểm danh. API chỉ cho admin hoặc giảng viên sở hữu phiên còn quản lý lớp; phiên phải ACTIVE/ENDED và bật allowManualReview. Khi bản ghi thay đổi trước khi lưu, trả HTTP 409 để client tải lại.

Mỗi thay đổi lưu AttendanceReview và AttendanceAuditLog trong cùng transaction với bản ghi điểm danh. Chứng cứ/xác minh khuôn mặt và BLE được giữ nguyên; source chuyển MANUAL. Có phép dùng quyết định MARK_EXCUSED, có mặt/đi muộn dùng MARK_PRESENT, vắng dùng MARK_ABSENT; newStatus lưu trạng thái chính xác.

API thống kê sinh viên bổ sung statusCounts và attendanceRate; bỏ các phiên bị hủy/chưa mở khỏi thống kê. Tỷ lệ = (PRESENT + LATE) / (PRESENT + LATE + ABSENT + REJECTED), trả null nếu chưa có bản ghi để tính. EXCUSED, REVIEW và PENDING không nằm trong mẫu số. Tổng buổi trong danh sách lớp dùng chung bộ tính lịch với điểm danh để khớp tuần nghỉ và giờ Việt Nam.

Riêng API sửa trạng thái điểm danh không cần đổi Prisma schema; cần deploy backend để frontend trên Render dùng được endpoint mới.
