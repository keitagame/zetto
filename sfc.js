
const CYCLES_PER_LINE = 170;
const DOTS_PER_LINE = 340;

class sfc{
    constructor(romBuffer) {
        this.bus = new bus();
        this.cpu = new cpu(this.bus);
        this.ppu = new ppu();
        this.apu = new apu();
        this.dma = new dma(this.bus);
        this.joypad = new joypad();
        this.cart = new cart(romBuffer);
        // constructor と reset() に追加
        this.nmiDelay = 0;
        this.bus.connect({
            cart: this.cart, ppu: this.ppu, apu: this.apu,
            dma: this.dma, joypad: this.joypad
        });
        this.masterCycles = 0;
        this.lineCarry = 0;
    }
    reset() {
        const country = this.cart.rom[this.cart.headerOffset + 0x19];
        const isPal = country >= 0x02 && country <= 0x0d;
        this.ppu.setRegion(isPal);
        this.masterCycles = 0;
        this.lineCarry = 0;
        this.cart.reset();
        this.ppu.reset();
        this.apu.reset();
        this.dma.reset();
        this.joypad.reset();
        this.bus.reset();
        this.cpu.reset();
    }
    stepFrame() {
        let frameComplete = false;
        while (!frameComplete) frameComplete = this.stepScanline();
        return this.ppu.frameBuffer;
    }
    stepScanline() {
        const ppu = this.ppu, bus = this.bus;
        const line = ppu.scanline;
        if (ppu.scanline === 0) {
            bus.onVblankEnd();
            this.dma.initHdma();
        }

        if (line >= 1 && line <= 224) {
            //ppu.renderLine(line - 1);
        }
        let lineCycles = this.lineCarry;
        let prevDot = -1;
        ppu.hDot = 0;

        while (lineCycles < CYCLES_PER_LINE) {
            let delta;
            if (this.dma.isActive) {
                delta = this.dma.step();
            } else {
                const prev = this.cpu.cycles;
                this.cpu.step();
                if (this.nmiDelay > 0 && --this.nmiDelay === 0 && bus.nmiEnabled) this.cpu.nmi();
                delta = this.cpu.cycles - prev;
                if (delta <= 0) delta = 1;
            }
            
            
            lineCycles += delta;
            this.apu.step(delta);
            this.cart.step(delta); 
            const dot = Math.min(DOTS_PER_LINE - 1, Math.floor((lineCycles / CYCLES_PER_LINE) * DOTS_PER_LINE));
            ppu.hDot = dot;
            bus.checkIrq(ppu.scanline, prevDot, dot);
            prevDot = dot;

            if (bus.nmiLate) {
                bus.nmiLate = false;
                this.cpu.nmi();
            }
            if (!this.dma.isActive && (bus.pollIrq() || this.cart.pollIrq())) {
                this.cpu.irq();
            }
        }
        this.lineCarry = lineCycles - CYCLES_PER_LINE;
        if (line >= 1 && line <= 224) {
            this.dma.stepHdma();
        }

        // ★ 4. 最後に scanline を進めて VBlank / フレーム終了を判定する
        const frameDone = ppu.stepScanline();
        
        

        
        
        if (ppu.nmiPending) {
            ppu.nmiPending = false;
            bus.onVblankStart();
            if (bus.nmiEnabled) this.nmiDelay = 2; 
            if (bus.autoJoypadEnabled) this.joypad.autoRead();
        }

        return frameDone;
    }
}