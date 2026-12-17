proxy_pass ${OCTOPUS_API_URL};
proxy_http_version 1.1;
proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
proxy_set_header X-Forwarded-Proto https;
# Claude import steps can take up to ~2 minutes (STEP_SECONDS in bootstrap/api.py).
proxy_read_timeout 180s;
proxy_send_timeout 180s;
