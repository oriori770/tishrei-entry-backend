import { Response } from "express";
import { statisticsService, EventEntry, EntryBucket, AttendanceResult } from "../services/statisticsService";
import { TenantRequest } from "../middleware/tenant";

export const getEventEntries = async (req: TenantRequest, res: Response): Promise<void> => {
    try {
      const entries: EventEntry[] = await statisticsService.getEventEntries(
        req.params.eventId,
        req.tenantId!
      );
      res.json(entries);
    } catch (err: any) {
      if (err.message === "Invalid eventId") {
        res.status(400).json({ error: err.message });
      } else {
        console.error(err);
        res.status(500).json({ error: "Failed to fetch event entries" });
      }
    }
  };

export const getAllEntriesByBucket = async (req: TenantRequest, res: Response): Promise<void> => {
    try {
      const buckets: EntryBucket[] = await statisticsService.getAllEntriesByBucket(req.tenantId!);
      res.json(buckets);
    } catch (err) {
      console.error(err);
      res.status(500).json({ error: "Failed to fetch all entries by bucket" });
    }
  };

export const getEventAttendance = async (req: TenantRequest, res: Response): Promise<void> => {
    try {
      const result: AttendanceResult = await statisticsService.getEventAttendance(
        req.params.eventId,
        req.tenantId!
      );
      res.json(result);
    } catch (error: any) {
      if (error.message === "Event not found") {
        res.status(404).json({ error: error.message });
      } else {
        console.error(error);
        res.status(500).json({ error: "Failed to calculate attendance" });
      }
    }
  };

export const getEventsAttendance = async (req: TenantRequest, res: Response): Promise<void> => {
    try {
      const results: AttendanceResult[] = await statisticsService.getEventsAttendance(req.tenantId!);
      res.json(results);
    } catch (error) {
      console.error(error);
      res.status(500).json({ error: "Failed to calculate attendance for events" });
    }
};