"""Internal HTTP service for shadow evaluation of the OOD research model."""
import argparse
import hmac
import importlib.metadata
import json
import logging
import os
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import BoundedSemaphore
from time import perf_counter

import joblib
from scipy.special import softmax

from corpus import CATALOG, HERE, SCHEMA, catalog, digest
from train import decide, text

LOG = logging.getLogger("vector_ood")
RUNTIME_LABEL = {"in_domain": "relevant", "ambiguous": "needs_clarification", "out_of_domain": "out_of_domain"}
RUNTIME_ACTION = {"in_domain": "answer", "ambiguous": "clarify", "out_of_domain": "redirect"}
MAX_BODY = 65536


class OodHTTPServer(ThreadingHTTPServer):
    request_queue_size = 32


class Classifier:
    def __init__(self, directory):
        path = directory / "classifier.joblib"
        manifest = json.loads((directory / "model.manifest.json").read_text(encoding="utf-8"))
        expected = {"model_sha256": digest(path), "catalog_sha256": digest(CATALOG), "schema_sha256": digest(SCHEMA),
                    "sklearn_version": importlib.metadata.version("scikit-learn")}
        if any(manifest.get(key) != value for key, value in expected.items()):
            raise ValueError("Artifact, catalog, schema or scikit-learn version mismatch")
        # Load only the artifact generated from this trusted checkout.
        self.model = joblib.load(path)
        self.manifest = manifest
        self.professions = catalog()
        if list(self.model.classes_) != manifest["labels"]:
            raise ValueError("Unexpected artifact labels")

    def classify(self, data):
        started = perf_counter()
        if not isinstance(data, dict) or set(data) != {"question", "profession_id", "grade", "history"}:
            raise ValueError("invalid_input")
        question, profession, grade, history = (data[field] for field in ("question", "profession_id", "grade", "history"))
        if not isinstance(question, str) or not 1 <= len(question.strip()) <= 500:
            raise ValueError("invalid_question")
        if type(grade) is not int or not 6 <= grade <= 11:
            raise ValueError("unsupported_grade")
        if not isinstance(profession, str) or profession not in self.professions:
            raise ValueError("unknown_profession")
        if not isinstance(history, list) or len(history) > 4:
            raise ValueError("invalid_history")
        turns = []
        for pair in history:
            if not isinstance(pair, dict) or set(pair) != {"question", "answer"}:
                raise ValueError("invalid_history_turn")
            for role, field, limit in [("user", "question", 500), ("assistant", "answer", 1500)]:
                value = pair[field]
                if not isinstance(value, str):
                    raise ValueError("invalid_history_value")
                turns.append({"role": role, "content": value[:limit]})
        row = {"question": question, "profession_name": self.professions[profession]["name"], "dialogue_history": turns}
        scores = softmax(self.model.decision_function([text(row, self.manifest["context"])]) /
                         self.manifest["temperature"], axis=1)
        picked = int(decide(scores, self.manifest["threshold"])[0])
        label = self.manifest["labels"][picked]
        return {"label": RUNTIME_LABEL[label], "action": RUNTIME_ACTION[label], "confidence": float(scores[0, picked]),
                "model_version": self.manifest["model_version"], "accepted": self.manifest["accepted"],
                "latency_ms": (perf_counter() - started)*1000}


def make_handler(classifier, token, slots):
    class Handler(BaseHTTPRequestHandler):
        def setup(self):
            super().setup()
            self.connection.settimeout(5)

        def log_message(self, *args):
            pass  # Do not log paths, headers or request bodies.

        def respond(self, status, body):
            encoded = json.dumps(body).encode()
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(encoded)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(encoded)

        def do_GET(self):
            if self.path != "/health":
                return self.respond(404, {"error": "not_found"})
            return self.respond(200, {"status": "ok", "model_version": classifier.manifest["model_version"],
                                      "accepted": classifier.manifest["accepted"]})

        def do_POST(self):
            if self.path != "/classify":
                return self.respond(404, {"error": "not_found"})
            presented = self.headers.get("Authorization", "").encode()
            if not hmac.compare_digest(presented, b"Bearer " + token):
                return self.respond(401, {"error": "unauthorized"})
            n = self.headers.get("Content-Length", "")
            if not n.isascii() or not n.isdecimal() or len(n) > 6 or not 0 < int(n) <= MAX_BODY:
                return self.respond(413, {"error": "invalid_size"})
            if self.headers.get_content_type() != "application/json":
                return self.respond(415, {"error": "content_type"})
            if not slots.acquire(blocking=False):
                return self.respond(503, {"error": "capacity"})
            try:
                result = classifier.classify(json.loads(self.rfile.read(int(n))))
            except (ValueError, TimeoutError):
                return self.respond(422, {"error": "invalid_input"})
            finally:
                slots.release()
            LOG.info("prediction label=%s model=%s elapsed_ms=%.2f",
                     result["label"], result["model_version"], result["latency_ms"])
            return self.respond(200, result)

    return Handler


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--artifact", type=Path, default=HERE / "results")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=int(os.environ.get("PORT", "8090")))
    args = parser.parse_args()
    secret = os.environ.get("ASSISTANT_OOD_TOKEN", "").encode()
    if len(secret) < 24:
        parser.error("Set ASSISTANT_OOD_TOKEN to a secret of at least 24 bytes")
    logging.basicConfig(level=logging.INFO)
    classifier = Classifier(args.artifact)
    server = OodHTTPServer((args.host, args.port), make_handler(classifier, secret, BoundedSemaphore(8)))
    server.serve_forever()
