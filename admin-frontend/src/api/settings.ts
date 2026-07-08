import { api } from "./client";
import type { AppSettings, AppSettingsUpdate } from "../types/api";

export const settingsApi = {
  get: (signal?: AbortSignal) => api.get<AppSettings>("/settings", undefined, signal),
  update: (payload: AppSettingsUpdate) => api.patch<AppSettings>("/settings", payload),
};
