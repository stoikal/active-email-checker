(function () {
    const disclaimerOverlay = document.getElementById("disclaimer-overlay");
    const disclaimerAccept = document.getElementById("disclaimer-accept");

    if (!localStorage.getItem("disclaimer_accepted")) {
        disclaimerOverlay.classList.remove("hidden");
    }

    disclaimerAccept.addEventListener("click", function () {
        localStorage.setItem("disclaimer_accepted", "1");
        disclaimerOverlay.classList.add("hidden");
    });

    const tabBtns = document.querySelectorAll(".tab-btn");
    const tabPanels = document.querySelectorAll(".tab-panel");

    tabBtns.forEach(function (btn) {
        btn.addEventListener("click", function () {
            tabBtns.forEach(function (b) { b.classList.remove("active"); });
            tabPanels.forEach(function (p) { p.classList.remove("active"); });
            btn.classList.add("active");
            document.getElementById("tab-" + btn.dataset.tab).classList.add("active");
        });
    });

    function statusIcon(status) {
        if (status === "verified") return "\u2705";
        if (status === "invalid") return "\u274C";
        return "\u26A0\uFE0F";
    }

    function statusLabel(status) {
        if (status === "verified") return "Verified";
        if (status === "invalid") return "Invalid";
        return "Uncertain";
    }

    var singleForm = document.getElementById("single-form");
    var singleResult = document.getElementById("single-result");

    singleForm.addEventListener("submit", function (e) {
        e.preventDefault();
        var email = document.getElementById("single-email").value.trim();
        if (!email) return;

        singleResult.classList.remove("hidden");
        singleResult.innerHTML = '<div class="result-item uncertain"><span>Checking...</span></div>';

        var btn = singleForm.querySelector("button");
        btn.disabled = true;

        fetch("/api/check", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ email: email }),
        })
            .then(function (r) { return r.json(); })
            .then(function (data) {
                var s = data.status || "uncertain";
                var cls = s;
                singleResult.innerHTML =
                    '<div class="result-item ' + cls + '">' +
                    '  <div>' +
                    '    <div class="result-badge ' + cls + '">' + statusIcon(s) + " " + statusLabel(s) + "</div>" +
                    '    <div class="result-detail">' + (data.email || email) + " &mdash; " + (data.detail || "") + "</div>" +
                    (data.normalized ? '    <div class="result-detail">Normalized: ' + data.normalized + "</div>" : "") +
                    (data.duplicate_of ? '    <div class="result-detail">Duplicate of: ' + data.duplicate_of + "</div>" : "") +
                    "  </div>" +
                    "</div>";
            })
            .catch(function () {
                singleResult.innerHTML = '<div class="result-item invalid"><span>Request failed. Please try again.</span></div>';
            })
            .finally(function () {
                btn.disabled = false;
            });
    });

    var bulkForm = document.getElementById("bulk-form");
    var bulkProgress = document.getElementById("bulk-progress");
    var bulkResults = document.getElementById("bulk-results");
    var progressBar = document.getElementById("progress-bar");
    var progressText = document.getElementById("progress-text");
    var progressWaiting = document.getElementById("progress-waiting");
    var resultsBody = document.getElementById("results-body");
    var exportBtn = document.getElementById("export-btn");
    var fileInput = document.getElementById("bulk-file");
    var fileNameSpan = document.getElementById("file-name");
    var currentTaskId = null;
    var pollInterval = null;

    fileInput.addEventListener("change", function () {
        fileNameSpan.textContent = fileInput.files.length ? fileInput.files[0].name : "";
    });

    bulkForm.addEventListener("submit", function (e) {
        e.preventDefault();

        var formData = new FormData();
        var emails = document.getElementById("bulk-emails").value.trim();
        var file = fileInput.files[0];

        if (file) {
            formData.append("file", file);
        } else if (emails) {
            formData.append("emails", emails);
        } else {
            return;
        }

        bulkProgress.classList.remove("hidden");
        bulkResults.classList.add("hidden");
        progressBar.style.width = "0%";
        progressText.textContent = "Starting...";
        progressWaiting.classList.add("hidden");

        var btn = bulkForm.querySelector("button[type='submit']");
        btn.disabled = true;

        fetch("/api/bulk", { method: "POST", body: formData })
            .then(function (r) { return r.json(); })
            .then(function (data) {
                if (data.error) {
                    progressText.textContent = "Error: " + data.error;
                    btn.disabled = false;
                    return;
                }
                currentTaskId = data.task_id;
                pollInterval = setInterval(pollStatus, 1000);
            })
            .catch(function () {
                progressText.textContent = "Request failed.";
                btn.disabled = false;
            });
    });

    function pollStatus() {
        if (!currentTaskId) return;

        fetch("/api/status/" + currentTaskId)
            .then(function (r) { return r.json(); })
            .then(function (data) {
                var pct = data.total ? (data.completed / data.total * 100) : 0;
                progressBar.style.width = pct + "%";
                progressText.textContent = "Checked " + data.completed + " of " + data.total + " emails";

                if (data.waiting) {
                    progressWaiting.textContent = data.waiting;
                    progressWaiting.classList.remove("hidden");
                } else {
                    progressWaiting.classList.add("hidden");
                }

                if (data.status === "completed") {
                    clearInterval(pollInterval);
                    pollInterval = null;
                    progressWaiting.classList.add("hidden");
                    progressText.textContent = "Completed! Checked " + data.total + " emails.";
                    loadResults();
                }
            });
    }

    function loadResults() {
        fetch("/api/results/" + currentTaskId)
            .then(function (r) { return r.json(); })
            .then(function (data) {
                resultsBody.innerHTML = "";
                data.results.forEach(function (item) {
                    var s = item.status || "uncertain";
                    var row = document.createElement("tr");
                    row.innerHTML =
                        "<td>" + (item.email || "") + "</td>" +
                        '<td class="status-' + s + '">' + statusIcon(s) + " " + statusLabel(s) + "</td>" +
                        "<td>" + (item.detail || "") + "</td>" +
                        "<td>" + (item.normalized || "") + "</td>" +
                        "<td>" + (item.duplicate_of || "") + "</td>";
                    resultsBody.appendChild(row);
                });
                bulkResults.classList.remove("hidden");
                var btn = bulkForm.querySelector("button[type='submit']");
                btn.disabled = false;
            });
    }

    exportBtn.addEventListener("click", function () {
        if (currentTaskId) {
            window.location.href = "/api/export/" + currentTaskId;
        }
    });
})();