import * as leaveRequestService from "./leave-requests.service.js";
import { notifyLeaveRequest } from "./leave-notifications.js";
import { notifyAttendanceRecordsChanged } from "../attendance/notifications/attendance.realtime.js";

export const createLeaveRequest = async (req, res) => {
  try {
    const studentId = req.user.id;
    const { classId, date, reason, evidence } = req.body;
    const parsedClassId = Number(classId);
    if (!Number.isInteger(parsedClassId) || !date || !reason) {
      return res.status(400).json({ message: "classId, date and reason are required" });
    }

    const request = await leaveRequestService.createLeaveRequest({
      studentId,
      classId: parsedClassId,
      date,
      reason,
      evidence
    });

    await notifyLeaveRequest(request, "CREATED");
    return res.status(201).json(request);
  } catch (error) {
    return res.status(error.statusCode || 500).json({ message: error.message });
  }
};

export const updateMyRequest = async (req, res) => {
  try {
    const updated = await leaveRequestService.updateStudentLeaveRequest(req.user, req.params.id, req.body);
    await notifyLeaveRequest(updated, "UPDATED");
    return res.json(updated);
  } catch (error) {
    return res.status(error.statusCode || 500).json({ message: error.message });
  }
};

export const deleteMyRequest = async (req, res) => {
  try {
    const request = await leaveRequestService.deleteStudentLeaveRequest(req.user, req.params.id);
    await notifyLeaveRequest(request, "DELETED");
    return res.json({ id: request.id, deleted: true });
  } catch (error) {
    return res.status(error.statusCode || 500).json({ message: error.message });
  }
};

export const getMyRequests = async (req, res) => {
  try {
    const studentId = req.user.id;
    const requests = await leaveRequestService.getStudentLeaveRequests(studentId);
    return res.json(requests);
  } catch (error) {
    return res.status(error.statusCode || 500).json({ message: error.message });
  }
};

export const getClassRequests = async (req, res) => {
  try {
    const { classId } = req.params;
    const requests = await leaveRequestService.getClassLeaveRequests(req.user, classId);
    return res.json(requests);
  } catch (error) {
    return res.status(error.statusCode || 500).json({ message: error.message });
  }
};

export const updateStatus = async (req, res) => {
  try {
    const { id } = req.params;
    const { status } = req.body;

    const updatedRequest = await leaveRequestService.updateLeaveRequestStatus(req.user, id, status, req.body.note);
    for (const sessionId of updatedRequest.updatedSessionIds) await notifyAttendanceRecordsChanged({ sessionId });
    await notifyLeaveRequest(updatedRequest);
    return res.json(updatedRequest);
  } catch (error) {
    return res.status(error.statusCode || 500).json({ message: error.message });
  }
};

export const getMyStatistics = async (req, res) => {
  try {
    const studentId = req.user.id;
    const stats = await leaveRequestService.getStudentStatistics(studentId);
    return res.json(stats);
  } catch (error) {
    return res.status(error.statusCode || 500).json({ message: error.message });
  }
};

export const getClassStatistics = async (req, res) => {
  try {
    const { classId } = req.params;
    const stats = await leaveRequestService.getClassStatistics(req.user, classId);
    return res.json(stats);
  } catch (error) {
    return res.status(error.statusCode || 500).json({ message: error.message });
  }
};
