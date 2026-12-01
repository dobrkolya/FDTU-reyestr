import base64
import hashlib
import json
import os
import secrets
import sqlite3
import sys
import time
from http import cookies
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse

HOST = "127.0.0.1"
PORT = 8080
DB_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "registry.db")
COOKIE_NAME = "student_registry_session"
PASSWORD_ITERATIONS = 260_000
MAX_REQUEST_SIZE = 20 * 1024 * 1024


def db():
    connection = sqlite3.connect(DB_PATH, timeout=10)
    connection.row_factory = sqlite3.Row
    connection.execute("PRAGMA foreign_keys = ON")
    return connection


def init_db():
    connection = db()
    connection.executescript(
        """
        CREATE TABLE IF NOT EXISTS users (
            id TEXT PRIMARY KEY,
            username TEXT UNIQUE NOT NULL,
            full_name TEXT NOT NULL,
            password_salt TEXT NOT NULL,
            password_hash TEXT NOT NULL,
            role TEXT NOT NULL CHECK(role IN ('main_admin', 'admin', 'user')),
            active INTEGER NOT NULL DEFAULT 1,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS sessions (
            token_hash TEXT PRIMARY KEY,
            user_id TEXT NOT NULL,
            expires_at INTEGER NOT NULL,
            FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
        );
        CREATE TABLE IF NOT EXISTS students (
            id TEXT PRIMARY KEY,
            data TEXT NOT NULL,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS faculties (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL UNIQUE,
            groups_json TEXT NOT NULL,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );
        """
    )
    connection.execute("DELETE FROM sessions WHERE expires_at < ?", (int(time.time()),))
    connection.commit()
    connection.close()


def password_hash(password, salt=None):
    if salt is None:
        salt = secrets.token_hex(16)
    digest = hashlib.pbkdf2_hmac(
        "sha256", password.encode("utf-8"), salt.encode("utf-8"), PASSWORD_ITERATIONS
    )
    return salt, base64.b64encode(digest).decode("ascii")


def password_matches(password, salt, stored_hash):
    _, candidate = password_hash(password, salt)
    return secrets.compare_digest(candidate, stored_hash)


def user_dict(row):
    if row is None:
        return None
    return {
        "id": row["id"],
        "username": row["username"],
        "fullName": row["full_name"],
        "role": row["role"],
        "active": bool(row["active"]),
        "createdAt": row["created_at"],
        "updatedAt": row["updated_at"],
    }


def utc_now():
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())


def json_bytes(payload, status=200):
    body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    return status, body


class RegistryHandler(BaseHTTPRequestHandler):
    server_version = "StudentRegistry/1.0"

    def log_message(self, fmt, *args):
        sys.stderr.write("%s - - [%s] %s\n" % (
            self.address_string(),
            self.log_date_time_string(),
            fmt % args,
        ))

    def send_response_bytes(self, status, body, content_type="application/json; charset=utf-8", extra_headers=None):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Cache-Control", "no-store")
        if extra_headers:
            for key, value in extra_headers:
                self.send_header(key, value)
        self.end_headers()
        self.wfile.write(body)

    def send_json(self, payload, status=200):
        status, body = json_bytes(payload, status)
        self.send_response_bytes(status, body)

    def read_json(self):
        length = int(self.headers.get("Content-Length", "0"))
        if length <= 0:
            return {}
        if length > MAX_REQUEST_SIZE:
            raise ValueError("Размер запроса превышает допустимый предел.")
        body = self.rfile.read(length)
        try:
            return json.loads(body.decode("utf-8"))
        except json.JSONDecodeError:
            raise ValueError("Некорректный JSON.")

    def cookies(self):
        raw = self.headers.get("Cookie", "")
        parsed = cookies.SimpleCookie()
        try:
            parsed.load(raw)
        except cookies.CookieError:
            return {}
        return parsed

    def current_user(self):
        parsed = self.cookies()
        if COOKIE_NAME not in parsed:
            return None
        token = parsed[COOKIE_NAME].value
        token_hash = hashlib.sha256(token.encode("utf-8")).hexdigest()
        connection = db()
        row = connection.execute(
            """
            SELECT u.* FROM sessions s
            JOIN users u ON u.id = s.user_id
            WHERE s.token_hash = ? AND s.expires_at > ? AND u.active = 1
            """,
            (token_hash, int(time.time())),
        ).fetchone()
        connection.close()
        return row

    def require_admin(self):
        user = self.current_user()
        if user is None:
            return None, ({"error": "Требуется вход в систему."}, 401)
        if user["role"] not in ("admin", "main_admin"):
            return None, ({"error": "Недостаточно прав."}, 403)
        return user, None

    def require_main_admin(self):
        user = self.current_user()
        if user is None:
            return None, ({"error": "Требуется вход в систему."}, 401)
        if user["role"] != "main_admin":
            return None, ({"error": "Только главный администратор может выполнить это действие."}, 403)
        return user, None

    def set_session(self, user_id):
        token = secrets.token_urlsafe(32)
        token_hash = hashlib.sha256(token.encode("utf-8")).hexdigest()
        expires_at = int(time.time()) + 12 * 60 * 60
        connection = db()
        connection.execute(
            "INSERT INTO sessions(token_hash, user_id, expires_at) VALUES (?, ?, ?)",
            (token_hash, user_id, expires_at),
        )
        connection.commit()
        connection.close()
        cookie = cookies.SimpleCookie()
        cookie[COOKIE_NAME] = token
        cookie[COOKIE_NAME]["httponly"] = True
        cookie[COOKIE_NAME]["samesite"] = "Strict"
        cookie[COOKIE_NAME]["path"] = "/"
        cookie[COOKIE_NAME]["max-age"] = str(12 * 60 * 60)
        return cookie[COOKIE_NAME].OutputString()

    def clear_session(self):
        parsed = self.cookies()
        if COOKIE_NAME in parsed:
            token_hash = hashlib.sha256(parsed[COOKIE_NAME].value.encode("utf-8")).hexdigest()
            connection = db()
            connection.execute("DELETE FROM sessions WHERE token_hash = ?", (token_hash,))
            connection.commit()
            connection.close()
        cookie = cookies.SimpleCookie()
        cookie[COOKIE_NAME] = ""
        cookie[COOKIE_NAME]["httponly"] = True
        cookie[COOKIE_NAME]["samesite"] = "Strict"
        cookie[COOKIE_NAME]["path"] = "/"
        cookie[COOKIE_NAME]["max-age"] = "0"
        return cookie[COOKIE_NAME].OutputString()

    def check_mutation_origin(self):
        if self.command not in ("POST", "PUT", "DELETE", "PATCH"):
            return True
        origin = self.headers.get("Origin")
        if not origin:
            return True
        host = self.headers.get("Host")
        return origin in ("http://%s" % host, "https://%s" % host)

    def do_HEAD(self):
        path = urlparse(self.path).path
        body = b""
        content_type = "text/plain; charset=utf-8"
        if path in ("/", "/index.html"):
            content_type = "text/html; charset=utf-8"
        elif path == "/app.js":
            content_type = "application/javascript; charset=utf-8"
        self.send_response_bytes(200, body, content_type)

    def do_GET(self):
        path = urlparse(self.path).path
        if path == "/" or path == "/index.html":
            self.serve_index()
            return
        if path == "/app.js":
            self.serve_app_js()
            return
        if path == "/api/bootstrap-status":
            connection = db()
            count = connection.execute("SELECT COUNT(*) AS count FROM users").fetchone()["count"]
            connection.close()
            self.send_json({"needsBootstrap": count == 0})
            return
        if path == "/api/me":
            user = self.current_user()
            if user is None:
                self.send_json({"authenticated": False}, 200)
            else:
                self.send_json({"authenticated": True, "user": user_dict(user)})
            return
        if path == "/api/students":
            user, error = self.require_admin()
            if error:
                self.send_json(*error)
                return
            connection = db()
            rows = connection.execute("SELECT id, data FROM students ORDER BY updated_at DESC").fetchall()
            connection.close()
            self.send_json({"students": [dict({"id": row["id"]}, **json.loads(row["data"])) for row in rows]})
            return
        if path == "/api/faculties":
            user, error = self.require_admin()
            if error:
                self.send_json(*error)
                return
            connection = db()
            rows = connection.execute("SELECT id, name, groups_json FROM faculties ORDER BY name").fetchall()
            connection.close()
            self.send_json({
                "faculties": [{
                    "id": row["id"],
                    "name": row["name"],
                    "groups": json.loads(row["groups_json"]),
                } for row in rows]
            })
            return
        if path == "/api/admin/users":
            user, error = self.require_main_admin()
            if error:
                self.send_json(*error)
                return
            connection = db()
            rows = connection.execute(
                "SELECT * FROM users ORDER BY created_at DESC"
            ).fetchall()
            connection.close()
            self.send_json({"users": [user_dict(row) for row in rows]})
            return
        self.send_json({"error": "Маршрут не найден."}, 404)

    def serve_index(self):
        index_path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "index.html")
        try:
            with open(index_path, "rb") as index_file:
                body = index_file.read()
        except FileNotFoundError:
            self.send_json({"error": "Файл интерфейса не найден."}, 500)
            return
        self.send_response_bytes(200, body, "text/html; charset=utf-8")

    def serve_app_js(self):
        js_path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "app.js")
        try:
            with open(js_path, "rb") as js_file:
                body = js_file.read()
        except FileNotFoundError:
            self.send_json({"error": "Файл интерфейса не найден."}, 500)
            return
        self.send_response_bytes(200, body, "application/javascript; charset=utf-8")

    def do_POST(self):
        path = urlparse(self.path).path
        if not self.check_mutation_origin():
            self.send_json({"error": "Некорректный источник запроса."}, 403)
            return
        try:
            payload = self.read_json()
        except ValueError as error:
            self.send_json({"error": str(error)}, 400)
            return

        if path == "/api/bootstrap":
            connection = db()
            count = connection.execute("SELECT COUNT(*) AS count FROM users").fetchone()["count"]
            if count != 0:
                connection.close()
                self.send_json({"error": "Главный администратор уже создан."}, 409)
                return
            username = str(payload.get("username", "")).strip().lower()
            full_name = str(payload.get("fullName", "")).strip()
            password = str(payload.get("password", ""))
            if len(username) < 3 or len(full_name) < 2 or len(password) < 8:
                connection.close()
                self.send_json({"error": "Логин от 3 символов, имя от 2, пароль от 8 символов."}, 400)
                return
            user_id = secrets.token_hex(16)
            salt, hashed = password_hash(password)
            now = utc_now()
            connection.execute(
                "INSERT INTO users(id, username, full_name, password_salt, password_hash, role, active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'main_admin', 1, ?, ?)",
                (user_id, username, full_name, salt, hashed, now, now),
            )
            connection.commit()
            connection.close()
            session_cookie = self.set_session(user_id)
            self.send_json({"authenticated": True}, 200, session_cookie)
            return

        if path == "/api/register":
            username = str(payload.get("username", "")).strip().lower()
            full_name = str(payload.get("fullName", "")).strip()
            password = str(payload.get("password", ""))
            if len(username) < 3 or len(full_name) < 2 or len(password) < 8:
                self.send_json({"error": "Логин от 3 символов, имя от 2, пароль от 8 символов."}, 400)
                return
            connection = db()
            existing = connection.execute("SELECT id FROM users WHERE username = ?", (username,)).fetchone()
            if existing:
                connection.close()
                self.send_json({"error": "Пользователь с таким логином уже зарегистрирован."}, 409)
                return
            user_id = secrets.token_hex(16)
            salt, hashed = password_hash(password)
            now = utc_now()
            connection.execute(
                "INSERT INTO users(id, username, full_name, password_salt, password_hash, role, active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'user', 1, ?, ?)",
                (user_id, username, full_name, salt, hashed, now, now),
            )
            connection.commit()
            connection.close()
            self.send_json({"message": "Регистрация отправлена. Для входа дождитесь выдачи прав администратора."})
            return

        if path == "/api/login":
            username = str(payload.get("username", "")).strip().lower()
            password = str(payload.get("password", ""))
            connection = db()
            row = connection.execute("SELECT * FROM users WHERE username = ?", (username,)).fetchone()
            connection.close()
            if row is None or not row["active"] or not password_matches(password, row["password_salt"], row["password_hash"]):
                self.send_json({"error": "Неверный логин или пароль."}, 401)
                return
            session_cookie = self.set_session(row["id"])
            self.send_json({"authenticated": True, "user": user_dict(row)}, 200, session_cookie)
            return

        if path == "/api/logout":
            clear_cookie = self.clear_session()
            self.send_response_bytes(200, json.dumps({"authenticated": False}).encode("utf-8"), extra_headers=[("Set-Cookie", clear_cookie)])
            return

        if path == "/api/students":
            user, error = self.require_admin()
            if error:
                self.send_json(*error)
                return
            student = payload
            student_id = secrets.token_hex(16)
            now = utc_now()
            connection = db()
            connection.execute(
                "INSERT INTO students(id, data, created_at, updated_at) VALUES (?, ?, ?, ?)",
                (student_id, json.dumps(student, ensure_ascii=False), now, now),
            )
            connection.commit()
            connection.close()
            student["id"] = student_id
            self.send_json({"student": student}, 201)
            return

        if path == "/api/faculties":
            user, error = self.require_admin()
            if error:
                self.send_json(*error)
                return
            name = str(payload.get("name", "")).strip()
            if len(name) < 2:
                self.send_json({"error": "Введите название факультета."}, 400)
                return
            faculty_id = secrets.token_hex(16)
            now = utc_now()
            connection = db()
            try:
                connection.execute(
                    "INSERT INTO faculties(id, name, groups_json, created_at, updated_at) VALUES (?, ?, '[]', ?, ?)",
                    (faculty_id, name, now, now),
                )
                connection.commit()
            except sqlite3.IntegrityError:
                connection.close()
                self.send_json({"error": "Факультет с таким названием уже существует."}, 409)
                return
            connection.close()
            self.send_json({"faculty": {"id": faculty_id, "name": name, "groups": []}}, 201)
            return

        self.send_json({"error": "Маршрут не найден."}, 404)

    def do_PUT(self):
        path = urlparse(self.path).path
        if not self.check_mutation_origin():
            self.send_json({"error": "Некорректный источник запроса."}, 403)
            return
        try:
            payload = self.read_json()
        except ValueError as error:
            self.send_json({"error": str(error)}, 400)
            return

        if path.startswith("/api/students/"):
            user, error = self.require_admin()
            if error:
                self.send_json(*error)
                return
            student_id = path.rsplit("/", 1)[1]
            connection = db()
            existing = connection.execute("SELECT id FROM students WHERE id = ?", (student_id,)).fetchone()
            if existing is None:
                connection.close()
                self.send_json({"error": "Студент не найден."}, 404)
                return
            payload["id"] = student_id
            connection.execute(
                "UPDATE students SET data = ?, updated_at = ? WHERE id = ?",
                (json.dumps(payload, ensure_ascii=False), utc_now(), student_id),
            )
            connection.commit()
            connection.close()
            self.send_json({"student": payload})
            return

        if path.startswith("/api/faculties/"):
            user, error = self.require_admin()
            if error:
                self.send_json(*error)
                return
            faculty_id = path.rsplit("/", 1)[1]
            connection = db()
            row = connection.execute("SELECT * FROM faculties WHERE id = ?", (faculty_id,)).fetchone()
            if row is None:
                connection.close()
                self.send_json({"error": "Факультет не найден."}, 404)
                return
            groups = payload.get("groups")
            if not isinstance(groups, list):
                connection.close()
                self.send_json({"error": "Некорректный список групп."}, 400)
                return
            connection.execute(
                "UPDATE faculties SET groups_json = ?, updated_at = ? WHERE id = ?",
                (json.dumps(groups, ensure_ascii=False), utc_now(), faculty_id),
            )
            connection.commit()
            connection.close()
            self.send_json({"faculty": {"id": faculty_id, "name": row["name"], "groups": groups}})
            return

        if path.startswith("/api/admin/users/"):
            user, error = self.require_main_admin()
            if error:
                self.send_json(*error)
                return
            parts = path.strip("/").split("/")
            if len(parts) != 5:
                self.send_json({"error": "Маршрут не найден."}, 404)
                return
            user_id = parts[3]
            action = parts[4]
            connection = db()
            target = connection.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()
            if target is None:
                connection.close()
                self.send_json({"error": "Пользователь не найден."}, 404)
                return
            if action == "grant":
                password = str(payload.get("password", ""))
                if len(password) < 8:
                    connection.close()
                    self.send_json({"error": "Пароль должен содержать не менее 8 символов."}, 400)
                    return
                salt, hashed = password_hash(password)
                now = utc_now()
                connection.execute(
                    "UPDATE users SET role = 'admin', password_salt = ?, password_hash = ?, active = 1, updated_at = ? WHERE id = ?",
                    (salt, hashed, now, user_id),
                )
                connection.execute("DELETE FROM sessions WHERE user_id = ?", (user_id,))
                connection.commit()
                connection.close()
                self.send_json({"message": "Права администратора выданы, пароль установлен."})
                return
            if action == "revoke":
                if target["role"] == "main_admin":
                    connection.close()
                    self.send_json({"error": "Нельзя отозвать права главного администратора."}, 403)
                    return
                now = utc_now()
                connection.execute(
                    "UPDATE users SET role = 'user', updated_at = ? WHERE id = ?",
                    (now, user_id),
                )
                connection.execute("DELETE FROM sessions WHERE user_id = ?", (user_id,))
                connection.commit()
                connection.close()
                self.send_json({"message": "Права администратора отозваны."})
                return
            if action == "password":
                password = str(payload.get("password", ""))
                if len(password) < 8:
                    connection.close()
                    self.send_json({"error": "Пароль должен содержать не менее 8 символов."}, 400)
                    return
                salt, hashed = password_hash(password)
                now = utc_now()
                connection.execute(
                    "UPDATE users SET password_salt = ?, password_hash = ?, updated_at = ? WHERE id = ?",
                    (salt, hashed, now, user_id),
                )
                connection.execute("DELETE FROM sessions WHERE user_id = ?", (user_id,))
                connection.commit()
                connection.close()
                self.send_json({"message": "Пароль пользователя изменён."})
                return
            connection.close()
            self.send_json({"error": "Неизвестное действие."}, 404)
            return

        self.send_json({"error": "Маршрут не найден."}, 404)

    def do_DELETE(self):
        path = urlparse(self.path).path
        if not self.check_mutation_origin():
            self.send_json({"error": "Некорректный источник запроса."}, 403)
            return
        if path.startswith("/api/students/"):
            user, error = self.require_admin()
            if error:
                self.send_json(*error)
                return
            student_id = path.rsplit("/", 1)[1]
            connection = db()
            result = connection.execute("DELETE FROM students WHERE id = ?", (student_id,))
            connection.commit()
            connection.close()
            if result.rowcount == 0:
                self.send_json({"error": "Студент не найден."}, 404)
                return
            self.send_json({"message": "Студент удалён."})
            return
        if path.startswith("/api/faculties/"):
            user, error = self.require_admin()
            if error:
                self.send_json(*error)
                return
            faculty_id = path.rsplit("/", 1)[1]
            connection = db()
            row = connection.execute("SELECT name FROM faculties WHERE id = ?", (faculty_id,)).fetchone()
            if row is None:
                connection.close()
                self.send_json({"error": "Факультет не найден."}, 404)
                return
            student_count = connection.execute("SELECT COUNT(*) AS count FROM students").fetchone()["count"]
            blocked = False
            if student_count:
                for student_row in connection.execute("SELECT data FROM students").fetchall():
                    student_data = json.loads(student_row["data"])
                    if student_data.get("faculty") == row["name"]:
                        blocked = True
                        break
            if blocked:
                connection.close()
                self.send_json({"error": "Нельзя удалить: на факультете числятся студенты."}, 409)
                return
            connection.execute("DELETE FROM faculties WHERE id = ?", (faculty_id,))
            connection.commit()
            connection.close()
            self.send_json({"message": "Факультет удалён."})
            return
        self.send_json({"error": "Маршрут не найден."}, 404)

    def send_json(self, payload, status=200, set_cookie=None):
        status, body = json_bytes(payload, status)
        headers = None
        if set_cookie:
            headers = [("Set-Cookie", set_cookie)]
        self.send_response_bytes(status, body, extra_headers=headers)


def run():
    init_db()
    server = ThreadingHTTPServer((HOST, PORT), RegistryHandler)
    print("Student registry running at http://%s:%d" % (HOST, PORT))
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    run()
