export function signalGroup(pid, signal) {
  try {
    process.kill(-pid, signal);
    return true;
  } catch (groupError) {
    if (groupError.code === "ESRCH") return true;
    try {
      process.kill(pid, signal);
      return true;
    } catch (err) {
      return err.code !== "ESRCH";
    }
  }
}
