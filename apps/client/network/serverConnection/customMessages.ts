// Pack-declared server messages (`custom { name, fields }`, declared with the kit's
// defineMessage): the engine checks the fields against the pack's schema, and the client calls
// the handler a game registered for the message. Unknown names are dropped with a warning.
import type { CustomMessage, MessageFields } from "@runic/kit";
import type { ServerMessage } from "@runic/protocol/wire";

type Custom = Extract<ServerMessage, { type: "custom" }>["payload"];

const handlers = new Map<string, (fields: Custom["fields"]) => void>();

/** Routes `message` to `handler` with its declared fields; returns the unregister. */
export function registerCustomMessage<S>(
  message: CustomMessage<S>,
  handler: (fields: MessageFields<S>) => void,
): () => void {
  // The engine sends only fields that match the declared schema.
  const route = (fields: Custom["fields"]) =>
    handler(fields as unknown as MessageFields<S>);
  handlers.set(message.name, route);
  return () => {
    if (handlers.get(message.name) === route) handlers.delete(message.name);
  };
}

export function handleCustomMessage({ name, fields }: Custom): void {
  const handler = handlers.get(name);
  if (!handler) {
    console.warn(`custom message "${name}" has no handler`);
    return;
  }
  try {
    handler(fields);
  } catch (err) {
    console.error(`custom message "${name}" handler failed`, err);
  }
}
