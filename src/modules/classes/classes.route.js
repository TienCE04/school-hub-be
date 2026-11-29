import * as controller from './classes.controller.js';
import { authenticate } from "../../shared/middleware/auth.middleware.js";
import { authorize } from "../../shared/middleware/role.middleware.js";
import express from 'express';

const router = express.Router();

router.get('/admin/all', authenticate, authorize(['ADMIN']), controller.getAllClasses);
router.get('/:id/members/manage', authenticate, authorize(['ADMIN']), controller.getAdminClassMembers);
router.get('/:id/members/candidates', authenticate, authorize(['ADMIN']), controller.getAvailableClassStudents);
router.put('/:id', authenticate, authorize(['TEACHER', 'ADMIN']), controller.updateClass);
router.delete('/:id', authenticate, authorize(['ADMIN']), controller.deleteClass);
router.post('/:id/members/manage', authenticate, authorize(['ADMIN']), controller.manageClassMembers);

router.get('/by-semester/:semesterId', authenticate, authorize(['STUDENT']), controller.getStudentClassesBySemester);
router.get('/', authenticate, controller.getMyClasses);
router.post('/join', authenticate, controller.joinClass);
router.get('/:classCode/posts', authenticate, controller.getClassPosts);
router.get('/:classCode', authenticate, controller.getClassByCode);
router.get('/:classCode/members/page', authenticate, controller.getClassRosterPage);
router.get('/:classCode/members', authenticate, controller.getClassMembers);
router.get('/:classCode/join-requests', authenticate, authorize(['TEACHER', 'ADMIN']), controller.getJoinRequests);
router.post('/:classCode/join-requests/:requestId/handle', authenticate, authorize(['TEACHER', 'ADMIN']), controller.handleJoinRequest);
router.post('/', authenticate, authorize(['TEACHER', 'ADMIN']), controller.createNewClass);
router.post('/posts', authenticate, authorize(['TEACHER', 'STUDENT', 'ADMIN']), controller.createNewPost);
router.get('/posts/:postId', authenticate, controller.getPostById);
router.put('/posts/:postId', authenticate, authorize(['TEACHER', 'STUDENT', 'ADMIN']), controller.updatePost);
router.delete('/posts/:postId', authenticate, authorize(['TEACHER', 'STUDENT', 'ADMIN']), controller.deletePost);

router.post('/posts/:postId/comments', authenticate, controller.createComment);
router.put('/posts/:postId/comments/:commentId', authenticate, controller.updateComment);
router.delete('/posts/:postId/comments/:commentId', authenticate, controller.deleteComment);
router.get('/:classCode/posts/:postId/stats', authenticate, authorize(['TEACHER', 'ADMIN']), controller.getAssignmentStats);
router.get(
  "/:classCode/assignments",
  authenticate,
  controller.getAssignments
);

export default router;
