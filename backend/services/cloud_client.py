"""
Desktop Backend Client for Catch Cloud Proxy (cloud_proxy/).
  - Auto 401 token refresh
  - Structured 402 paywall errors (PAYWALL_REQUIRED / INSUFFICIENT_CREDITS)
  - Structured 429 fair-use / rate-limit errors
  - Never logs Bearer tokens, refresh tokens, or API keys
"""

from typing import Any, Dict, Optional

import httpx

from backend.config import CLOUD_PROXY_URL


class CloudApiError(RuntimeError):
    def __init__(self, status_code: int, code: str, message: str, payload: Optional[Dict[str, Any]] = None):
        super().__init__(message)
        self.status_code = status_code
        self.code = code
        self.message = message
        self.payload = payload or {}


class CloudClient:
    def __init__(
        self,
        base_url: Optional[str] = None,
        access_token: Optional[str] = None,
        refresh_token: Optional[str] = None,
        device_id: Optional[str] = None,
    ):
        self.base_url = (base_url or CLOUD_PROXY_URL).rstrip("/")
        self.access_token = access_token or ""
        self.refresh_token = refresh_token or ""
        self.device_id = device_id or ""

    def _headers(self, extra: Optional[Dict[str, str]] = None) -> Dict[str, str]:
        hdr: Dict[str, str] = {}
        if self.access_token:
            hdr["Authorization"] = f"Bearer {self.access_token}"
        if self.device_id:
            hdr["X-Catch-Device-Id"] = self.device_id
        if extra:
            hdr.update(extra)
        return hdr

    def _try_refresh(self) -> bool:
        if not self.refresh_token:
            return False
        try:
            res = httpx.post(
                f"{self.base_url}/v1/auth/refresh",
                json={"refresh_token": self.refresh_token},
                timeout=15.0,
            )
            if res.status_code == 200:
                data = res.json()
                self.access_token = data.get("access_token", self.access_token)
                self.refresh_token = data.get("refresh_token", self.refresh_token)
                return True
        except Exception:
            pass
        return False

    def request(
        self,
        method: str,
        path: str,
        json_body: Optional[Dict[str, Any]] = None,
        headers: Optional[Dict[str, str]] = None,
        timeout: float = 60.0,
    ) -> Dict[str, Any]:
        url = f"{self.base_url}{path}"
        res = httpx.request(method, url, json=json_body, headers=self._headers(headers), timeout=timeout)

        if res.status_code == 401 and self._try_refresh():
            res = httpx.request(method, url, json=json_body, headers=self._headers(headers), timeout=timeout)

        if res.status_code >= 400:
            try:
                body = res.json()
                detail = body.get("detail", body)
            except Exception:
                detail = {"code": "HTTP_ERROR", "message": res.text[:240]}
            if isinstance(detail, dict):
                code = str(detail.get("code") or ("INSUFFICIENT_CREDITS" if res.status_code == 402 else "HTTP_ERROR"))
                msg = str(detail.get("message") or code)
                payload = detail
            else:
                code = "PAYWALL_REQUIRED" if res.status_code == 402 else "HTTP_ERROR"
                msg = str(detail)
                payload = {}
            raise CloudApiError(res.status_code, code, msg, payload)

        return res.json()

    def get_entitlements(self) -> Dict[str, Any]:
        return self.request("GET", "/v1/entitlements", timeout=20.0)

    def reserve_job(self, duration_seconds: float, idempotency_key: str, project_id: Optional[str] = None) -> Dict[str, Any]:
        return self.request(
            "POST",
            "/v1/jobs/reserve",
            json_body={
                "duration_seconds": duration_seconds,
                "idempotency_key": idempotency_key,
                "project_id": project_id,
            },
        )

    def complete_job(self, job_id: str) -> Dict[str, Any]:
        return self.request("POST", f"/v1/jobs/{job_id}/complete")

    def fail_job(self, job_id: str, reason: str = "upstream_error") -> Dict[str, Any]:
        return self.request("POST", f"/v1/jobs/{job_id}/fail", json_body={"reason": reason})

    def consume_clean_export(self, export_id: str) -> Dict[str, Any]:
        return self.request("POST", "/v1/exports/consume-clean", json_body={"export_id": export_id})

    def proxy_chat(self, payload: Dict[str, Any]) -> Dict[str, Any]:
        return self.request("POST", "/v1/proxy/chat", json_body=payload, timeout=90.0)

    def submit_telemetry(self, payload: Dict[str, Any]) -> Dict[str, Any]:
        return self.request("POST", "/v1/telemetry/outcomes", json_body=payload, timeout=20.0)

    def delete_telemetry(self) -> Dict[str, Any]:
        return self.request("DELETE", "/v1/telemetry/my-data", timeout=20.0)
