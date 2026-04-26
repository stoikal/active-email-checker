import csv
import io
import uuid
import atexit
from threading import Thread

from flask import Flask, render_template, request, jsonify

import gmail_checker
import verifier

app = Flask(__name__)

bulk_tasks = {}


def check_single_email(email):
    email = email.strip()
    if gmail_checker.is_gmail(email):
        return gmail_checker.check_gmail_sync(email)
    else:
        return verifier.verify_email(email)


@app.route("/")
def index():
    return render_template("index.html")


@app.route("/api/check", methods=["POST"])
def api_check():
    data = request.get_json()
    if not data or "email" not in data:
        return jsonify({"error": "Missing 'email' field"}), 400

    email = data["email"].strip()
    if not email:
        return jsonify({"error": "Empty email"}), 400

    result = check_single_email(email)
    return jsonify(result)


def run_bulk_check(task_id, emails):
    results = []
    total = len(emails)
    seen_normalized = {}

    for i, email in enumerate(emails):
        email = email.strip()
        if not email:
            continue

        result = check_single_email(email)

        if gmail_checker.is_gmail(email):
            norm = result.get("normalized", gmail_checker.normalize_gmail(email))
            if norm in seen_normalized:
                result["duplicate_of"] = seen_normalized[norm]
                result["status"] = "invalid"
                result["detail"] = f"Duplicate of {seen_normalized[norm]}"
            else:
                seen_normalized[norm] = email
        results.append(result)

        progress = {
            "task_id": task_id,
            "completed": i + 1,
            "total": total,
            "current_email": email,
            "status": "running",
        }
        if gmail_checker.is_gmail(email) and i < total - 1:
            progress["waiting"] = "Waiting 5s before next Gmail check..."
        bulk_tasks[task_id]["progress"] = progress

    bulk_tasks[task_id]["results"] = results
    bulk_tasks[task_id]["progress"] = {
        "task_id": task_id,
        "completed": total,
        "total": total,
        "status": "completed",
    }


@app.route("/api/bulk", methods=["POST"])
def api_bulk():
    emails = []

    if "file" in request.files:
        file = request.files["file"]
        if file.filename:
            content = file.read().decode("utf-8", errors="replace")
            if file.filename.endswith(".csv"):
                reader = csv.reader(io.StringIO(content))
                for row in reader:
                    for cell in row:
                        cell = cell.strip()
                        if cell and "@" in cell:
                            emails.append(cell)
            else:
                for line in content.splitlines():
                    line = line.strip()
                    if line and "@" in line:
                        emails.append(line)
    else:
        data = request.get_json() or request.form
        email_text = data.get("emails", "")
        for line in email_text.splitlines():
            for part in line.split(","):
                part = part.strip()
                if part and "@" in part:
                    emails.append(part)

    if not emails:
        return jsonify({"error": "No emails provided"}), 400

    task_id = str(uuid.uuid4())
    bulk_tasks[task_id] = {"progress": {"task_id": task_id, "completed": 0, "total": len(emails), "status": "pending"}, "results": None}

    thread = Thread(target=run_bulk_check, args=(task_id, emails), daemon=True)
    thread.start()

    return jsonify({"task_id": task_id, "total": len(emails)})


@app.route("/api/status/<task_id>")
def api_status(task_id):
    task = bulk_tasks.get(task_id)
    if not task:
        return jsonify({"error": "Task not found"}), 404
    return jsonify(task["progress"])


@app.route("/api/results/<task_id>")
def api_results(task_id):
    task = bulk_tasks.get(task_id)
    if not task:
        return jsonify({"error": "Task not found"}), 404
    return jsonify({"task_id": task_id, "results": task.get("results", [])})


@app.route("/api/export/<task_id>")
def api_export(task_id):
    task = bulk_tasks.get(task_id)
    if not task or not task.get("results"):
        return jsonify({"error": "No results available"}), 404

    output = io.StringIO()
    writer = csv.writer(output)
    writer.writerow(["Email", "Status", "Detail", "Normalized", "Duplicate Of"])
    for r in task["results"]:
        writer.writerow([
            r.get("email", ""),
            r.get("status", ""),
            r.get("detail", ""),
            r.get("normalized", ""),
            r.get("duplicate_of", ""),
        ])

    from flask import Response
    return Response(
        output.getvalue(),
        mimetype="text/csv",
        headers={"Content-Disposition": f"attachment; filename=results_{task_id[:8]}.csv"},
    )


if __name__ == "__main__":
    atexit.register(gmail_checker.shutdown)
    app.run(debug=True, port=5000)