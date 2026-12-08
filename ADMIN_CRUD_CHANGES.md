# Admin CRUD — trạng thái backend hiện tại

Tài liệu này mô tả các API quản trị đang được mount trong source backend, không phải danh sách thay đổi của một release riêng. Base path là /api; endpoint cần đăng nhập dùng Bearer access token.

## 1. Phạm vi và phân quyền

Backend chưa có router Admin riêng. Chức năng quản trị được phân bố ở Users, Classes và Schedule:

| Nghiệp vụ | Endpoint chính | Quyền route |
|---|---|---|
| Tài khoản | /api/users CRUD, reset mật khẩu | ADMIN |
| Danh sách và thành viên lớp | /api/classes/admin/all, /:id/members/manage, /:id/members/candidates | ADMIN |
| Sửa/xóa lớp | PUT/DELETE /api/classes/:id | TEACHER/ADMIN cho PUT; ADMIN cho DELETE |
| Học kỳ, môn và lịch | /api/schedule | ADMIN với các thao tác ghi và danh sách môn quản trị |
| Tạo lớp từ mã lịch | POST /api/classes | TEACHER/ADMIN |
| Đăng ký tài khoản | POST /api/auth/register | ADMIN |

Route role chỉ là lớp kiểm soát đầu vào. Một số thao tác còn kiểm tra quyền sở hữu hoặc thành viên lớp trong service. Ví dụ, TEACHER chỉ sửa được lớp mình là giảng viên thành viên; ADMIN được bỏ qua điều kiện đó. TEACHER không được đổi người phụ trách lớp.

## 2. Quản lý tài khoản

### API

| Method | Endpoint | Ghi chú |
|---|---|---|
| GET | /api/users?page=1&limit=20&role=STUDENT&search=nguyen | ADMIN; tìm theo tên, email, mã sinh viên |
| POST | /api/users | ADMIN; tạo user và có thể tạo profile cùng lúc |
| GET | /api/users/:id | ADMIN |
| PUT | /api/users/:id | ADMIN; cập nhật các field được gửi |
| POST | /api/users/:id/reset-password | ADMIN; body có newPassword |
| DELETE | /api/users/:id | ADMIN |
| POST | /api/auth/register | ADMIN; endpoint đăng ký tài khoản tương đương auth, payload theo register DTO |

Danh sách users có dạng { users, total, page, limit, totalPages }. page mặc định là 1; limit mặc định 20 và được giới hạn trong khoảng 1–100. role nhận ADMIN, TEACHER hoặc STUDENT. Kết quả list/detail/create/update không trả password.

POST /api/users nhận name, email, password, role, studentCode? và profile?; role mặc định STUDENT. Ví dụ:

    {
      "name": "Nguyen Van A",
      "email": "a@example.edu.vn",
      "password": "minimum-6-chars",
      "role": "STUDENT",
      "studentCode": "SV001",
      "profile": {
        "phone": "0900000000",
        "birthDate": "2005-01-01",
        "emailPersonal": "a.personal@example.com",
        "nameSchool": "School of Computing",
        "nameClass": "K70-IT1",
        "major": "Computer Science",
        "department": "Information Technology",
        "title": "",
        "story": ""
      }
    }

Profile hỗ trợ phone, birthDate, emailPersonal, nameSchool, nameClass, major, department, title và story. Field profile rỗng được lưu thành null.

PUT /api/users/:id nhận các field cần sửa trong name, email, role, studentCode, profile. Student phải luôn có studentCode; khi chuyển user khỏi STUDENT, studentCode được xóa. Tên/email được trim, email viết thường. Email và studentCode có unique constraint.

Reset password nhận { "newPassword": "..." }; mật khẩu tối thiểu 6 ký tự, backend hash bằng bcrypt và thu hồi toàn bộ refresh token của user đó.

Các giới hạn khi xóa/cập nhật:

- Admin không thể tự hạ role khỏi ADMIN hoặc tự xóa tài khoản.
- Không thể xóa admin cuối cùng.
- Xóa user là hard delete. Nếu quan hệ dữ liệu học tập/lịch sử bị foreign key bảo vệ, API trả lỗi và không xóa được user.
- Lỗi CRUD users hiện thường trả JSON { message } với HTTP 400; user không tồn tại ở GET detail trả HTTP 404.

## 3. Quản lý lớp

### API

| Method | Endpoint | Quyền | Kết quả |
|---|---|---|---|
| GET | /api/classes/admin/all?page=1&limit=20&search=math | ADMIN | { classes, total, page, limit, totalPages } |
| GET | /api/classes/:id/members/manage?page=1&limit=20&search=nguyen | ADMIN | Trang thành viên của lớp |
| GET | /api/classes/:id/members/candidates?search=SV001 | ADMIN | { users }; tối đa 15 sinh viên phù hợp |
| POST | /api/classes/:id/members/manage | ADMIN | Thêm/xóa một hoặc nhiều thành viên |
| PUT | /api/classes/:id | TEACHER/ADMIN | Cập nhật lớp; một số field chỉ ADMIN được đổi |
| DELETE | /api/classes/:id | ADMIN | Xóa lớp nếu không có phiên điểm danh |

Danh sách lớp tìm theo name hoặc code, sắp xếp lớp mới trước. Mỗi phần tử gồm thông tin lớp, các thành viên role TEACHER, membersCount, postsCount và subject đang liên kết. Phân trang giống users, limit tối đa 100.

Trang members/manage tìm theo tên/email/mã sinh viên, mặc định 20 và tối đa 50 thành viên mỗi trang. candidates chỉ tìm khi từ khóa dài ít nhất 2 ký tự; chỉ trả sinh viên chưa nằm trong lớp.

PUT /api/classes/:id có thể nhận name, description, semesterId, code và teacherId:

    {
      "name": "Software Engineering - A",
      "description": "Updated description",
      "semesterId": 3,
      "code": "SE-A-2026",
      "teacherId": 25
    }

name và code sau trim không được rỗng; code phải duy nhất. semesterId phải là học kỳ tồn tại. Nếu lớp đã liên kết Subject thì học kỳ lớp phải khớp học kỳ Subject. teacherId phải là user TEACHER; gửi null để bỏ giảng viên phụ trách. Chỉ ADMIN được gửi teacherId. Khi đổi giảng viên, backend đồng bộ thành viên TEACHER của lớp và Subject; lịch của giảng viên mới phải không bị trùng.

Có thêm cơ chế nối lại lịch cũ khi ADMIN cập nhật code hoặc semesterId của lớp chưa có Subject liên kết: backend tìm Subject cùng classCode + semesterId, nối Subject.classId và gắn các thành viên Subject vào lớp. Với TEACHER, chỉ lịch được gán cho chính giảng viên mới được nối. Nếu lịch đã thuộc một lớp khác, thao tác bị từ chối. Việc cập nhật mã lớp cũng đồng bộ classCode của Subject đang gắn.

Quản lý thành viên chấp nhận một trong hai dạng:

    { "action": "add", "userId": 31 }

hoặc:

    { "addUserIds": [31, 32], "removeUserIds": [33] }

action nhận add/remove. Backend trả { addedCount, removedCount }; userId phải tồn tại. API này quản lý thành viên lớp, không tự giới hạn danh sách ở STUDENT.

Xóa lớp chạy transaction. Backend từ chối nếu lớp từng có AttendanceSession để giữ lịch sử điểm danh. Nếu đủ điều kiện, xóa attachments của post/comment/submission, comments, submissions, posts và liên kết Subject.classId; bản ghi Subject và lịch học không bị xóa. Members/join requests được xóa theo quan hệ của schema.

## 4. Quản lý học kỳ

### API

| Method | Endpoint | Quyền |
|---|---|---|
| GET | /api/schedule | Bearer; trả danh sách học kỳ |
| POST | /api/schedule | ADMIN |
| PUT | /api/schedule/semesters/:id | ADMIN |
| DELETE | /api/schedule/semesters/:id | ADMIN |

Danh sách trả mảng học kỳ gồm id, semesterName, startDate, endDate, totalWeeks, weekRanges và subjectCount.

Tạo học kỳ bắt buộc semesterName, startDate và totalWeeks. Backend tự tính endDate theo ngày bắt đầu và số tuần; không lấy endDate từ request. weekRanges không bắt buộc; mặc định là một range bao phủ từ tuần 1 đến totalWeeks. Range có thể dùng dạng object { startWeek, endWeek } hoặc cặp [startWeek, endWeek]. Các range phải tăng dần, không chồng nhau và nằm trong số tuần của kỳ.

Ví dụ:

    {
      "semesterName": "2026.1",
      "startDate": "2026-09-01",
      "totalWeeks": 20,
      "weekRanges": [
        { "startWeek": 1, "endWeek": 8 },
        { "startWeek": 10, "endWeek": 20 }
      ]
    }

Update nhận các field tương tự; field bỏ qua giữ giá trị cũ, endDate được tính lại. Backend kiểm tra weekRanges của các Subject trước khi chấp nhận chỉnh sửa kỳ. Không thể xóa học kỳ đang có Subject hoặc Class.

## 5. Quản lý môn/lịch học và nhập lịch

### API

| Method | Endpoint | Quyền |
|---|---|---|
| GET | /api/schedule/semesters/:semesterId/subjects | ADMIN |
| POST | /api/schedule/:semesterId/subjects | ADMIN |
| PUT | /api/schedule/subjects/:id | ADMIN |
| DELETE | /api/schedule/subjects/:id | ADMIN |
| POST | /api/schedule/semesters/:semesterId/import | ADMIN |

Danh sách môn admin được sắp theo ngày bắt đầu, giờ bắt đầu và tên; mỗi Subject có class, teacher, students, classId, semesterId, classCode, session, location, startDate, startTime, endTime, weekRanges và số thành viên sinh viên.

Tạo môn cần title, subjectCode, location, session, startDate, startTime, endTime. session là MORNING, AFTERNOON hoặc EVENING; endTime phải sau startTime. teacherId và studentIds là tùy chọn nhưng phải trỏ tới user đúng role. Có thể truyền classId để gắn lớp có sẵn hoặc classCode để tìm/tạo lớp; nếu bỏ classCode backend tạo mã 6 chữ số. Lớp phải thuộc cùng học kỳ và không được gắn với lịch khác. Subject và lớp/roster được cập nhật trong transaction. weekRanges được kiểm tra theo học kỳ.

Ví dụ:

    {
      "title": "Software Engineering",
      "subjectCode": "SE101",
      "classCode": "SE-A-2026",
      "location": "Room 301",
      "session": "MORNING",
      "startDate": "2026-09-05",
      "startTime": "2026-09-05T07:00:00+07:00",
      "endTime": "2026-09-05T09:00:00+07:00",
      "teacherId": 25,
      "studentIds": [31, 32]
    }

Update Subject nhận một phần của title, subjectCode, classCode, location, session, startDate, startTime, endTime, weekRanges, classId, teacherId, studentIds. Field không được hỗ trợ sẽ bị từ chối. teacherId: null gỡ teacher; studentIds thay toàn bộ danh sách sinh viên của Subject; classId: null bỏ liên kết lớp. Đổi giờ/tuần/giảng viên sẽ kiểm tra xung đột lịch giảng viên. Đổi classCode của Subject đang có lớp sẽ đồng bộ mã lớp đó.

Import nhận { "rows": [...] } và tối đa 2.000 dòng. Mỗi dòng cần studentCode, subjectCode, classCode, title, startDate, startTime, endTime; location mặc định “Chưa có phòng”, session có thể bỏ qua để suy ra theo giờ địa phương, teacherEmail là tùy chọn. Giờ dạng HH:mm được hiểu theo Asia/Ho_Chi_Minh. Các dòng cùng khóa lịch/lớp được gộp thành Subject và nhận nhiều sinh viên; thông tin môn trong các dòng cùng nhóm phải đồng nhất. Backend kiểm tra toàn bộ mã sinh viên/giảng viên và xung đột lịch trước khi commit transaction. API trả importedSubjects, importedRows và message. Lớp phù hợp được tạo hoặc tái sử dụng, Subject.classId được gắn, roster lớp được đồng bộ.

Khi xóa Subject, các SubjectMember bị xóa theo quan hệ; lớp liên kết vẫn còn và attendance session đặt subjectId thành null theo quan hệ schema. Học kỳ đang chứa Subject không thể xóa.

## 6. Quan hệ giữa tạo lớp và lịch

POST /api/classes (TEACHER/ADMIN) nhận name, semesterId, description? và code?. Nếu gửi mã đã có Subject thuộc học kỳ đó, backend tạo lớp với đúng mã, liên kết Subject.classId và thêm người tạo cùng các thành viên được gán trong lịch vào lớp. TEACHER chỉ được tạo từ lịch được gán cho mình; ADMIN có thể tạo từ lịch phù hợp. Nếu không có mã, backend tạo mã 6 chữ số. Không thể tái sử dụng một Subject đã liên kết với lớp khác.

Các endpoint quản trị dùng các model hiện có trong prisma/schema.prisma. Đối chiếu source: users, classes, schedule services/controllers/DTO/repositories và prisma/schema.prisma.
