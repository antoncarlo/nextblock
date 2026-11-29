// Entry point of the Supabase function. The rules are in handler.ts.
import { handleRequest } from './handler.ts';

declare const Deno: {
  env: { get(name: string): string | undefined };
  serve(handler: (request: Request) => Promise<Response>): void;
};

Deno.serve((request) =>
  handleRequest(request, {
    env: (name) => Deno.env.get(name),
    fetch,
    log: (line) => console.error(line),
    now: () => Date.now(),
  }),
);
