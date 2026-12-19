/**
 * RetroAchievements クライアント基盤
 * - ROMハッシュ (MD5) 計算（WebCryptoではなく軽量MD5を使用、または外部ライブラリ連携）
 * - ログイン / ゲーム情報取得 / 実績解除通知 / ハートビート(KeepAlive)
 * - 毎フレーム呼び出せる tick() フック
 */
class RetroAchievementsClient {
    constructor(options = {}) {
        // CORS回避用プロキシURLなどを指定可能
        this.apiBase = options.apiBase || 'https://retroachievements.org/dorequest.php';
        this.username = localStorage.getItem('ra-user') || '';
        this.token = localStorage.getItem('ra-token') || '';
        this.gameId = 0;
        this.gameTitle = '';
        this.achievements = [];
        this.unlocked = new Set();
        this.onNotify = options.onNotify || ((msg) => console.log('[RA]', msg));
        this.pingTimer = null;
        this.enabled = false;
    }

    get isLoggedIn() {
        return !!(this.username && this.token);
    }

    async request(params) {
        const qs = new URLSearchParams(params).toString();
        const res = await fetch(`${this.apiBase}?${qs}`, { method: 'GET' });
        if (!res.ok) throw new Error(`RA API Error: ${res.status}`);
        return res.json();
    }

    /**
     * ユーザー名とパスワード（またはConnect APIトークン）でログイン
     */
    async login(username, password) {
        const data = await this.request({ r: 'login', u: username, p: password });
        if (!data.Success) throw new Error(data.Error || 'ログインに失敗しました');
        this.username = data.User;
        this.token = data.Token;
        localStorage.setItem('ra-user', this.username);
        localStorage.setItem('ra-token', this.token);
        this.onNotify(`RAログイン成功: ${this.username}`);
        return data;
    }

    /**
     * パスワードを使わず、取得済みトークンで直接認証
     */
    setToken(username, token) {
        this.username = username;
        this.token = token;
        localStorage.setItem('ra-user', this.username);
        localStorage.setItem('ra-token', this.token);
    }

    /**
     * ROM読み込み時に呼ぶ: ハッシュからゲームIDと実績一覧を取得
     */
    async loadGame(romBytes, md5Hex) {
        if (!this.isLoggedIn) return;
        try {
            const idRes = await this.request({ r: 'gameid', m: md5Hex });
            if (!idRes.Success || !idRes.GameID) {
                this.onNotify('RA未登録のROMです');
                this.enabled = false;
                return;
            }
            this.gameId = idRes.GameID;

            const patchRes = await this.request({
                r: 'patch',
                u: this.username,
                t: this.token,
                g: this.gameId,
            });
            if (!patchRes.Success) return;

            this.gameTitle = patchRes.PatchData.Title || '';
            this.achievements = patchRes.PatchData.Achievements || [];
            this.unlocked.clear();

            // 既取得の実績を取得
            const ulRes = await this.request({
                r: 'unlocks',
                u: this.username,
                t: this.token,
                g: this.gameId,
                h: 0, // ソフトコアモード (0) / ハードコアモード (1)
            });
            if (ulRes.Success && Array.isArray(ulRes.UserUnlocks)) {
                ulRes.UserUnlocks.forEach((id) => this.unlocked.add(id));
            }

            this.enabled = true;
            this.onNotify(`RA接続完了: ${this.gameTitle} (${this.achievements.length}件)`);
            this.startPing();
        } catch (err) {
            console.warn('RA loadGame failed:', err);
            this.onNotify('RAサーバーに接続できませんでした');
        }
    }

    /**
     * ゲームプレイ中であることを通知 (2分間隔)
     */
    startPing() {
        this.stopPing();
        const sendPing = () => {
            if (!this.enabled || !this.gameId) return;
            this.request({
                r: 'ping',
                u: this.username,
                t: this.token,
                g: this.gameId,
                m: `Playing ${this.gameTitle}`,
            }).catch(() => {});
        };
        sendPing();
        this.pingTimer = setInterval(sendPing, 120000);
    }

    stopPing() {
        if (this.pingTimer) {
            clearInterval(this.pingTimer);
            this.pingTimer = null;
        }
    }

    /**
     * 実績解除を送信
     */
    async awardAchievement(achId, title = '') {
        if (!this.enabled || this.unlocked.has(achId)) return;
        this.unlocked.add(achId);
        try {
            const res = await this.request({
                r: 'awardachievement',
                u: this.username,
                t: this.token,
                a: achId,
                h: 0,
                m: '',
            });
            if (res.Success) {
                this.onNotify(`実績解除: ${title || '#' + achId}`);
            }
        } catch (err) {
            console.warn('RA award failed:', err);
        }
    }

    /**
     * 毎フレーム呼ばれるフック（bus経由でWRAMを読み出し、条件評価を行う）
     * rcheevos-wasm を組み込む場合は、この関数内から rc_client_do_frame() を呼びます。
     */
    tick(emulator) {
        if (!this.enabled || !emulator) return;
        // 例: WRAM $7E0000〜$7FFFFF の読み取り関数
        // const readWram = (offset) => emulator.bus.read(0x7e0000 + offset);
    }
}