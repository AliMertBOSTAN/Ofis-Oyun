module.exports = {
  // ── Saha ──────────────────────────────────────────────────────────────────
  FIELD_WIDTH:      1200,   // Sahanın piksel cinsinden genişliği
  FIELD_HEIGHT:     600,    // Sahanın piksel cinsinden yüksekliği
  GOAL_WIDTH:       120,    // Kale açıklığının yüksekliği
  GOAL_DEPTH:       40,     // Kalenin sahaya uzanan derinliği

  // ── Oyuncu ────────────────────────────────────────────────────────────────
  PLAYER_RADIUS:          18,   // Oyuncu dairesinin yarıçapı
  PLAYER_BOUNDARY_MARGIN: 60,   // Oyuncunun saha çizgisinin kaç piksel dışına çıkabildiği
  PLAYER_FRICTION:  0.82,   // Her tick oyuncu hızı bu oranla çarpılır (1'e yakın = az sürtünme)
  PLAYER_ACCEL:     0.55,   // Tuşa basıldığında tick başına hız artışı
  MAX_PLAYER_SPEED: 7,      // Oyuncunun ulaşabileceği maksimum hız

  // ── Top ───────────────────────────────────────────────────────────────────
  BALL_RADIUS:      12,     // Topun yarıçapı
  BALL_FRICTION:    0.970,  // Her tick top hızı bu oranla çarpılır (1'e yakın = daha uzun kayar)

  // ── Çarpışma ──────────────────────────────────────────────────────────────
  WALL_RESTITUTION: 0.55,    // Duvara / oyuncuya çarpmada kalan hız oranı (1 = tam elastik)

  // ── Vuruş & Pas ───────────────────────────────────────────────────────────
  PLAYER_BALL_TRANSFER: 0.6, // Oyuncunun topa doğru hızının topa aktarılan oranı (top duruyorken itme hissi)
  KICK_FORCE:       9,      // Normal temas vuruş kuvveti
  MAX_POWER_CHARGE: 40,     // Güçlü vuruş için maksimum şarj süresi (tick)
  POWER_SHOT_BASE:  15,     // Tam şarjlı vuruşun topa verdiği maksimum kuvvet

  // ── Dash ──────────────────────────────────────────────────────────────────
  DASH_FORCE:       21,     // Shift ile yapılan dash'in anlık hız artışı
  DASH_COOLDOWN:    300,    // Dash'ler arasındaki bekleme süresi (tick; 60 tick = 1 saniye)

  // ── Oyun Akışı ────────────────────────────────────────────────────────────
  TICK_RATE:        60,     // Sunucunun saniyedeki fizik/güncelleme sayısı
  GOAL_COOLDOWN:    150,    // Gol sonrası yeniden başlamadan önceki bekleme süresi (tick)
};
