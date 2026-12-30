const { readFileSync } = process.getBuiltinModule("fs");
const PROBE = `${import.meta.dirname}/../tests/box-probe.txt`;

export function isInsideBox({ probe = PROBE, read = readFileSync } = {}) {
  try {
    read(probe);
    return false;
  } catch (error) {
    return error?.code === "EPERM";
  }
}

export const mustRefuse = ({ platform = process.platform, inside = isInsideBox } = {}) =>
  platform === "darwin" && !inside();
