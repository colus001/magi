import {
  createServer as createHttpServer,
  type IncomingMessage,
  type ServerOptions,
  type ServerResponse,
} from "node:http"

export const createSafeHttpServer = (
  options: ServerOptions,
  listener: (request: IncomingMessage, response: ServerResponse) => void,
) =>
  createHttpServer(options, (request, response) => {
    const rawPathname = request.url?.split(/[?#]/, 1)[0] ?? ""
    if (/%(?:25|2e)/i.test(rawPathname) || /(?:^|\/)(?:\.\.?)(?:\/|$)/.test(rawPathname)) {
      response.writeHead(404).end("Not found")
      return
    }
    listener(request, response)
  })
