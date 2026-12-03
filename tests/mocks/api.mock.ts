import type { ApiRequest, IFreeAgentClient } from "../../src/client";

/** A route answers one path from its query. */
export type Route = (
  query: Record<string, string | number | undefined>,
) => unknown;

/**
 * Read-only API fake answering by path. Any write throws, so a test that
 * passes through it proves the code under test never writes.
 */
export class ApiMock implements IFreeAgentClient {
  /** Requests seen, in order. */
  readonly requests: ApiRequest[] = [];
  private readonly routes: Record<string, Route>;

  constructor(routes: Record<string, Route>) {
    this.routes = routes;
  }

  /** Answer from the route for the path. */
  async request<T>(request: ApiRequest): Promise<T> {
    this.requests.push(request);
    if ((request.method ?? "GET") !== "GET")
      throw new Error(`ApiMock refuses ${request.method} ${request.path}`);
    const route = this.routes[request.path];
    if (!route) throw new Error(`ApiMock has no route for ${request.path}`);
    return route(request.query ?? {}) as T;
  }
}
