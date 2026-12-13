export function createSectionTree() {
  const sections = [];
  const stack = [];
  let nextLocalId = 1;
  const add = ({ level, inHierarchy = true, ...fields }) => {
    let parentLocalId = null;
    if (inHierarchy) {
      while (stack.length && stack[stack.length - 1].level >= level) stack.pop();
      parentLocalId = stack.length ? stack[stack.length - 1].localId : null;
    }
    const localId = nextLocalId++;
    sections.push({ localId, parentLocalId, ord: sections.length, level, ...fields });
    if (inHierarchy) stack.push({ level, localId });
  };
  return { sections, add };
}
