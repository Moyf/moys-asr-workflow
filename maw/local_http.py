"""HTTP servers for MAW's numeric loopback endpoints."""

from http.server import ThreadingHTTPServer
from socketserver import TCPServer


class LocalHTTPServer(ThreadingHTTPServer):
    def server_bind(self) -> None:
        # HTTPServer calls getfqdn() before listen(). On macOS a stalled
        # reverse lookup can exhaust the Launcher's entire startup budget.
        TCPServer.server_bind(self)
        self.server_name, self.server_port = self.server_address[:2]
