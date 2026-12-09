const serviceWorkerBase =
    import.meta.env.BASE_URL.replace(/\/$/, "");
const SERVICE_WORKER_URL = `${serviceWorkerBase ?? ""}/service-worker.js`;

export function registerServiceWorker(): void {
    const isProd = import.meta.env.PROD;
    if (!isProd) return;
    if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;

    window.addEventListener("load", () => {
        navigator.serviceWorker
            .register(SERVICE_WORKER_URL)
            .then((registration) => registration.update())
            .catch((err) => {
                console.warn("[sw] registration failed", err);
            });
    });
}

