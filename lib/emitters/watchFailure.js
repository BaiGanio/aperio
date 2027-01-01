export function watchFailure(target) {
  let failure = null;
  return {
    get failure() { return failure; },
    emitter: {
      send(event) {
        if (event?.failed || event?.type === "error") failure = event.text || "The request failed.";
        else if (event?.type === "stream_end") failure = null;
        target.send(event);
      },
    },
  };
}
