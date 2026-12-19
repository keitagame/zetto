
class cart {
    constructor(buf) {
        let data = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
        if (data.length % 1024 === 512) data = data.subarray(512); 

        const det = this.detectMapper(data);
        this.mapper = det.type;                     
        this.headerOffset = det.off;
        this.isHiROM = this.mapper !== 'lorom';     
        this.isExHiROM = this.mapper === 'exhirom';

        const padded = Math.max(0x8000, Math.ceil(data.length / 0x8000) * 0x8000);
        if (padded !== data.length) {
            const p = new Uint8Array(padded);
            p.set(data);
            data = p;
        }
        this.rom = data;

        const h = this.headerOffset;
        let title = '';
        for (let i = 0; i < 21; i++) {
            const c = this.rom[h + i];
            title += (c >= 0x20 && c <= 0x7e) ? String.fromCharCode(c) : ' ';
        }
        this.title = title.trim();
        this.checksum = this.rom[h + 0x1e] | (this.rom[h + 0x1f] << 8);

        const code = this.rom[h + 0x18];
        this.hasSram = code > 0 && code <= 9;
        const size = this.hasSram ? (0x400 << code) : 0x2000;
        this.sram = new Uint8Array(size);
        this.sramMask = size - 1;
        this.sramDirty = false;
        
        this.sramLowBanks = !(this.mapper === 'lorom' && this.rom.length > 0x200000);

        this.buildRomMap();
        this.chipType = this.detectChip();
        this.chip = createSpecialChip(this.chipType, this);
        this.loadFromStorage();
    }
    
    reset() {
        if (this.chip && this.chip.reset) this.chip.reset();
    }
    pollIrq() {
        return (this.chip && this.chip.pollIrq) ? this.chip.pollIrq() : false;
    }
    
    step(cpuCycles) {
        if (this.chip && this.chip.step) this.chip.step(cpuCycles);
    }

    
    detectChip() {
        const h = this.headerOffset;
        const mode = this.rom[h + 0x15];
        const type = this.rom[h + 0x16];
        const sub  = (this.rom[h - 1] !== undefined) ? this.rom[h - 0x05] : 0; 

        if (mode === 0x23 || (type >= 0x33 && type <= 0x35)) return 'sa1';
        if (mode === 0x32 || (type >= 0x43 && type <= 0x45)) return 'sdd1';
        if (mode === 0x3a || type === 0xf5 || type === 0xf9) return 'spc7110';
        if (type >= 0x13 && type <= 0x1a) return 'superfx';
        if (type === 0x23) return 'obc1';
        if (type === 0xf3) return 'cx4';
        if (type >= 0x03 && type <= 0x05) return 'dsp1'; 
        if (type === 0xf6 && this.rom[h + 0x17] === 0x0a) return 'st010';
        return null;
    }

    detectMapper(rom) {
        const cands = [
            { type: 'lorom',   off: 0x7fc0 },
            { type: 'hirom',   off: 0xffc0 },
            { type: 'exhirom', off: 0x40ffc0 },
        ];
        let best = { type: 'lorom', off: 0x7fc0 }, bestScore = -1;
        for (const c of cands) {
            if (c.type === 'exhirom' && rom.length <= 0x400000) continue;
            const s = this.scoreHeader(rom, c.off, c.type);
            if (s > bestScore) { bestScore = s; best = c; }
        }
        return best;
    }

    scoreHeader(rom, off, type) {
        if (rom.length < off + 0x40) return -1;
        let score = 0;

        const complement = rom[off + 0x1c] | (rom[off + 0x1d] << 8);
        const checksum   = rom[off + 0x1e] | (rom[off + 0x1f] << 8);
        if (((complement + checksum) & 0xffff) === 0xffff) score += 4;

        
        const mode = rom[off + 0x15];
        const want = type === 'lorom' ? 0 : type === 'hirom' ? 1 : 5;
        if ((mode & 0x0f) === want) score += 3;
        if ((mode & 0xe0) === 0x20) score += 1;

        const reset = rom[off + 0x3c] | (rom[off + 0x3d] << 8);
        if (reset >= 0x8000) score += 2;

        let ascii = 0;
        for (let i = 0; i < 21; i++) {
            const ch = rom[off + i];
            if (ch >= 0x20 && ch <= 0x7e) ascii++;
        }
        if (ascii >= 15) score += 2;

        
        if (rom[off + 0x18] <= 9) score += 1;

        return score;
    }

    static mirror(addr, size) {
        if (size === 0) return 0;
        let base = 0;
        let mask = 1 << 23;
        while (addr >= size) {
            while (!(addr & mask)) mask >>= 1;
            addr -= mask;
            if (size > mask) {
                size -= mask;
                base += mask;
            }
            mask >>= 1;
        }
        return base + addr;
    }

    buildRomMap() {
        const map = new Int32Array(512).fill(-1);
        const size = this.rom.length;
        for (let bank = 0; bank < 256; bank++) {
            for (let half = 0; half < 2; half++) {
                let lin = -1;
                const b = bank & 0x7f;
                if (this.mapper === 'lorom') {
                    if (half === 1 || b >= 0x40) lin = b << 15;
                    } else if(this.mapper === 'hirom') {
                    if (half === 1 || bank >= 0xc0 || (bank >= 0x40 && bank <= 0x7d)) {
                    lin = ((bank & 0x3f) << 16) | (half << 15);
                    }
                    }
                    else { // exhirom
                    if (bank >= 0xc0) lin = ((bank - 0xc0) << 16) | (half << 15);
                    else if (bank >= 0x80) { if (half === 1) lin = ((bank - 0x80) << 16) | 0x8000; }
                    else if (bank >= 0x40) { if (bank <= 0x7d) lin = 0x400000 + (((bank - 0x40) << 16) | (half << 15)); }
                    else if (half === 1) lin = 0x400000 + ((bank << 16) | 0x8000);
                }
                if (lin >= 0) map[(bank << 1) | half] = cart.mirror(lin, size);
            }
        }
        this.romMap = map;
    }

    sramIndex(bank, addr) {

        if (!this.hasSram) return -1;
        if (this.mapper === 'lorom') {
            if (addr >= 0x8000) return -1;
            const b = bank & 0x7f;
            if (b < 0x70) return -1;
            //if (bank >= 0x80 && this.rom.length >= 0x200000) return -1;
            if (bank < 0x80 && !this.sramLowBanks) return -1; 
            //if (this.rom.length >= 0x200000 && b >= 0x78) return -1;
            return (((bank & 0x0f) << 15) | addr) & this.sramMask;
        }
        
        const b = bank & 0x7f;
        if (b >= 0x20 && b <= 0x3f && addr >= 0x6000 && addr <= 0x7fff) {
            return (((bank & 0x1f) << 13) | (addr & 0x1fff)) & this.sramMask;
        }
        return -1;
    }

    
    read(bank, addr, mdr) {
        if (this.chip) {
            const v = this.chip.read(bank, addr, mdr);
            if (v !== undefined) return v;
        }
        const si = this.sramIndex(bank, addr);
        if (si >= 0) return this.sram[si];
        const base = this.romMap[((bank & 0xff) << 1) | (addr >> 15)];
        if (base < 0) return undefined;
        return this.rom[base + (addr & 0x7fff)];
    }

    write(bank, addr, value) {
        if (this.chip && this.chip.write(bank, addr, value)) return;
        
        const si = this.sramIndex(bank, addr);
        if (si >= 0) {
            value &= 0xff;
            if (this.sram[si] !== value) {
                this.sram[si] = value;
                this.sramDirty = true;
            }
        }
    }

    get saveKey() {
        return `snes-sram:${this.title}:${this.checksum.toString(16)}:${this.rom.length}`;
    }

    exportSram() { return this.sram; }

    importSram(bytes) {
        this.sram.set(bytes.subarray(0, this.sram.length));
        this.sramDirty = false;
    }

    loadFromStorage() {
        if (!this.hasSram) return;
        try {
            const s = localStorage.getItem(this.saveKey);
            if (!s) return;
            const bin = atob(s);
            const u = new Uint8Array(bin.length);
            for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
            this.importSram(u);
        } catch (e) { /* ストレージ不可・破損は無視 */ }
    }

    // cart.js の flushSram() を以下に置き換え
    flushSram() {
        if (!this.hasSram || !this.sramDirty) return;
        try {
            let bin = '';
            for (let i = 0; i < this.sram.length; i += 0x2000) {
                bin += String.fromCharCode.apply(null, this.sram.subarray(i, i + 0x2000));
            }
            localStorage.setItem(this.saveKey, btoa(bin));
            localStorage.setItem(this.saveKey + ':ts', String(Date.now()));
            this.sramDirty = false;
        if (typeof this.onSramFlush === 'function') {
            this.onSramFlush(this);
        }
        } catch (e) { }
    }
}