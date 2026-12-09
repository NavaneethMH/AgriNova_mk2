import type { ZodError } from "zod";

/** "humidityPercent" -> "Humidity percent", ["values","areaHectares"] -> "Area hectares". */
function fieldName(path: PropertyKey[]) {
  const last = [...path].reverse().find(part => typeof part === "string" && !["json", "values"].includes(part));
  if (typeof last !== "string") return "This value";
  const words = last.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** One short, plain-English sentence for the first validation problem. */
export function friendlyZodMessage(error: ZodError) {
  const issue = error.issues[0];
  if (!issue) return "Some of the information entered is not valid.";
  const name = fieldName(issue.path);
  const details = issue as unknown as { maximum?: number | bigint; minimum?: number | bigint; origin?: string };
  switch (issue.code) {
    case "too_big":
      return details.origin === "string" ? `${name} must be at most ${details.maximum} characters.`
        : details.origin === "array" ? `${name} has too many items (maximum ${details.maximum}).`
        : `${name} must be at most ${details.maximum}.`;
    case "too_small":
      return details.origin === "string" ? `${name} must be at least ${details.minimum} characters.`
        : details.origin === "array" ? `${name} needs at least ${details.minimum} items.`
        : `${name} must be at least ${details.minimum}.`;
    case "invalid_type":
      return `${name} is missing or has the wrong type.`;
    default:
      // Custom checks (e.g. "The field boundary crosses over itself.") already read well.
      return issue.message;
  }
}
