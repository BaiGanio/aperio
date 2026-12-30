export const OFFICE_SETUP_TIMEOUT_MS = 60_000;
export const OFFICE_JOB_TIMEOUT_MS = 120_000;
export const officeCallTimeoutMs = () => OFFICE_SETUP_TIMEOUT_MS + OFFICE_JOB_TIMEOUT_MS + 10_000;
