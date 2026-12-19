/**
 * クラウド自動セーブマネージャー
 * 既存の cart.js の saveKey / exportSram / importSram と連携します。
 */
class CloudSaveManager {
    constructor(options = {}) {
        // バックエンドAPIのエンドポイント（ご自身のサーバーやWorker等に差し替えてください）
        this.endpoint = options.endpoint || '';
        this.token = options.token || localStorage.getItem('cloudsave-token') || '';
        this.enabled = !!this.endpoint;
        this.syncTimer = null;
        this.debounceMs = options.debounceMs || 3000; // 書き込み停止3秒後に自動送信
        this.onStatus = options.onStatus || (() => {});
    }

    setConfig({ endpoint, token }) {
        if (endpoint !== undefined) this.endpoint = endpoint;
        if (token !== undefined) {
            this.token = token;
            localStorage.setItem('cloudsave-token', token);
        }
        this.enabled = !!this.endpoint;
    }

    // Uint8Array -> Base64
    static bytesToBase64(bytes) {
        let bin = '';
        for (let i = 0; i < bytes.length; i += 0x2000) {
            bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x2000));
        }
        return btoa(bin);
    }

    // Base64 -> Uint8Array
    static base64ToBytes(b64) {
        const bin = atob(b64);
        const u = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
        return u;
    }

    /**
     * ROM起動時にクラウドから最新セーブを取得し、ローカルより新しければ反映する
     */
    async pull(cart) {
        if (!this.enabled || !cart.hasSram) return false;
        try {
            const url = `${this.endpoint}?key=${encodeURIComponent(cart.saveKey)}`;
            const res = await fetch(url, {
                headers: this.token ? { Authorization: `Bearer ${this.token}` } : {},
            });
            if (!res.ok) return false;
            const data = await res.json(); // 期待形式: { sramBase64: "...", updatedAt: 1734567890000 }
            if (!data || !data.sramBase64) return false;

            const localTime = Number(localStorage.getItem(cart.saveKey + ':ts') || 0);
            if (!data.updatedAt || data.updatedAt >= localTime) {
                const bytes = CloudSaveManager.base64ToBytes(data.sramBase64);
                cart.importSram(bytes);
                localStorage.setItem(cart.saveKey, data.sramBase64);
                localStorage.setItem(cart.saveKey + ':ts', String(data.updatedAt || Date.now()));
                this.onStatus('クラウドセーブを同期しました');
                return true;
            }
        } catch (err) {
            console.warn('Cloud pull failed:', err);
        }
        return false;
    }

    /**
     * SRAM変更を検知した際にデバウンスしてクラウドへ自動アップロード
     */
    schedulePush(cart) {
        if (!this.enabled || !cart.hasSram) return;
        clearTimeout(this.syncTimer);
        this.syncTimer = setTimeout(() => this.push(cart), this.debounceMs);
    }

    async push(cart) {
        if (!this.enabled || !cart.hasSram) return false;
        try {
            const sramBase64 = CloudSaveManager.bytesToBase64(cart.exportSram());
            const updatedAt = Date.now();
            const res = await fetch(this.endpoint, {
                method: 'PUT',
                headers: {
                    'Content-Type': 'application/json',
                    ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}),
                },
                body: JSON.stringify({
                    key: cart.saveKey,
                    title: cart.title,
                    sramBase64,
                    updatedAt,
                }),
            });
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            localStorage.setItem(cart.saveKey + ':ts', String(updatedAt));
            this.onStatus('クラウドに自動保存しました');
            return true;
        } catch (err) {
            console.warn('Cloud push failed:', err);
            this.onStatus('クラウド保存に失敗（ローカルには保存済み）');
            return false;
        }
    }
}