import {
  type ElementId,
  type Operation,
  RgaDocument,
} from "../../../packages/crdt/src/index.js";

export function applyTextChange(
  document: RgaDocument,
  nextText: string,
): Operation[] {
  const previousCharacters = [...document.toString()];
  const nextCharacters = [...nextText];
  let prefix = 0;
  while (
    prefix < previousCharacters.length &&
    prefix < nextCharacters.length &&
    previousCharacters[prefix] === nextCharacters[prefix]
  ) {
    prefix++;
  }

  let suffix = 0;
  while (
    suffix < previousCharacters.length - prefix &&
    suffix < nextCharacters.length - prefix &&
    previousCharacters[previousCharacters.length - 1 - suffix] ===
      nextCharacters[nextCharacters.length - 1 - suffix]
  ) {
    suffix++;
  }

  const visibleIds = document.getVisibleElementIds();
  if (visibleIds.length !== previousCharacters.length) {
    throw new Error("Document elements do not match rendered text");
  }

  const operations: Operation[] = [];
  const previousEnd = previousCharacters.length - suffix;
  for (let index = previousEnd - 1; index >= prefix; index--) {
    const elementId = visibleIds[index];
    if (elementId === undefined) {
      throw new Error("Missing element ID for rendered character");
    }
    operations.push(document.delete(elementId));
  }

  let parentId: ElementId | null = null;
  if (prefix > 0) {
    const previousId = visibleIds[prefix - 1];
    if (previousId === undefined) {
      throw new Error("Missing parent element for text insertion");
    }
    parentId = previousId;
  }
  const nextEnd = nextCharacters.length - suffix;
  for (let index = prefix; index < nextEnd; index++) {
    const value = nextCharacters[index];
    if (value === undefined) {
      throw new Error("Missing character in text change");
    }
    const operation = document.insert(parentId, value);
    operations.push(operation);
    parentId = operation.elementId;
  }

  return operations;
}
