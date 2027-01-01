import { serveExtractors } from "../../../../lib/helpers/extractWorkerHost.js";

serveExtractors({
  text(source) {
    const eaten = [];
    while (source === "eat") eaten.push(new Array(100_000).fill(eaten.length));
    return source.toUpperCase();
  },
});
