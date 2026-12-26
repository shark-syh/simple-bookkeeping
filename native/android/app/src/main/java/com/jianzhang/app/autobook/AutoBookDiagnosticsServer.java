package com.jianzhang.app.autobook;

import android.content.Context;

import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;

/**
 * Diagnostic-build-only, read-only report endpoint for a USB-tethered PC.
 * It is bound to all interfaces but rejects clients outside the Android USB
 * RNDIS subnet, so it is not reachable from normal Wi-Fi/LAN clients.
 */
final class AutoBookDiagnosticsServer {
    static final int PORT = 38927;
    private static final String ALLOWED_PREFIX = "192.168.42.";
    private static final Object LOCK = new Object();
    private static volatile boolean running = false;
    private static volatile String lastError = "";
    private static ServerSocket serverSocket;
    private static Thread thread;

    private AutoBookDiagnosticsServer() {}

    static boolean ensureStarted(Context context) {
        Context app = context.getApplicationContext();
        if (app == null) {
            app = context;
        }
        synchronized (LOCK) {
            if (running && serverSocket != null && !serverSocket.isClosed()) {
                return true;
            }
            try {
                ServerSocket socket = new ServerSocket();
                socket.setReuseAddress(true);
                socket.bind(new InetSocketAddress("0.0.0.0", PORT));
                serverSocket = socket;
                running = true;
                lastError = "";
                final Context serverContext = app;
                thread = new Thread(() -> acceptLoop(serverContext, socket), "JianzhangDiagHttp");
                thread.setDaemon(true);
                thread.start();
                AutoBookDiagnostics.log(app, "HTTP", "listening port=" + PORT
                        + " clients=" + ALLOWED_PREFIX + "*");
                return true;
            } catch (Throwable error) {
                running = false;
                lastError = error.getClass().getSimpleName() + ": " + error.getMessage();
                AutoBookDiagnostics.logError(app, "HTTP", "listen failed port=" + PORT, error);
                return false;
            }
        }
    }

    static JSONObject diagnosticSnapshot() {
        JSONObject snapshot = new JSONObject();
        try {
            snapshot.put("enabled", true);
            snapshot.put("running", running);
            snapshot.put("port", PORT);
            snapshot.put("allowedClientPrefix", ALLOWED_PREFIX);
            snapshot.put("lastError", lastError);
            ServerSocket socket = serverSocket;
            snapshot.put("bound", socket != null && !socket.isClosed());
        } catch (Exception ignored) {
        }
        return snapshot;
    }

    private static void acceptLoop(Context app, ServerSocket listener) {
        while (!listener.isClosed()) {
            try {
                Socket client = listener.accept();
                try {
                    handle(app, client);
                } catch (Throwable error) {
                    AutoBookDiagnostics.logError(app, "HTTP", "request failed", error);
                } finally {
                    try {
                        client.close();
                    } catch (IOException ignored) {
                    }
                }
            } catch (Throwable error) {
                if (!listener.isClosed()) {
                    AutoBookDiagnostics.logError(app, "HTTP", "accept failed", error);
                    try {
                        Thread.sleep(250);
                    } catch (InterruptedException interrupted) {
                        Thread.currentThread().interrupt();
                        return;
                    }
                }
            }
        }
    }

    private static void handle(Context app, Socket client) throws IOException {
        client.setSoTimeout(3000);
        String remote = client.getInetAddress() == null ? "" : client.getInetAddress().getHostAddress();
        BufferedReader reader = new BufferedReader(new InputStreamReader(client.getInputStream(), StandardCharsets.UTF_8));
        String requestLine = reader.readLine();
        if (requestLine == null) {
            return;
        }
        String[] parts = requestLine.split(" ");
        if (parts.length < 2) {
            send(client, 400, "text/plain; charset=utf-8", "bad request");
            return;
        }
        if (!remote.startsWith(ALLOWED_PREFIX)) {
            AutoBookDiagnostics.log(app, "HTTP", "rejected remote=" + remote);
            send(client, 403, "text/plain; charset=utf-8", "only the USB-tethered PC may read diagnostics");
            return;
        }
        String method = parts[0];
        String path = parts[1].split("\\?", 2)[0];
        if (!"GET".equals(method)) {
            send(client, 405, "text/plain; charset=utf-8", "read-only endpoint");
            return;
        }
        if ("/diag".equals(path) || "/diag.json".equals(path) || "/diagnostics.json".equals(path)) {
            String report = AutoBookDiagnostics.buildReport(app);
            AutoBookDiagnostics.log(app, "HTTP", "report read by " + remote + " chars=" + report.length());
            send(client, 200, "application/json; charset=utf-8", report);
            return;
        }
        send(client, 404, "text/plain; charset=utf-8", "not found");
    }

    private static void send(Socket client, int status, String type, String body) throws IOException {
        byte[] bytes = body.getBytes(StandardCharsets.UTF_8);
        String reason = status == 200 ? "OK" : status == 403 ? "Forbidden" : status == 404 ? "Not Found" : "Error";
        String headers = "HTTP/1.1 " + status + " " + reason + "\r\n"
                + "Content-Type: " + type + "\r\n"
                + "Content-Length: " + bytes.length + "\r\n"
                + "Cache-Control: no-store\r\n"
                + "X-Content-Type-Options: nosniff\r\n"
                + "Connection: close\r\n\r\n";
        OutputStream output = client.getOutputStream();
        output.write(headers.getBytes(StandardCharsets.US_ASCII));
        output.write(bytes);
        output.flush();
    }
}
