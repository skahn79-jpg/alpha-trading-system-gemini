'use strict';

/** KR watchlist shared by the MOS board and the morning briefing. Alerts only. */
const MOS_BOARD_WATCHLIST = Object.freeze([
  Object.freeze({ code: '005930', name: '삼성전자', sectorId: 'KR_SEMIS_IT', market: 'KR' }),
  Object.freeze({ code: '000660', name: 'SK하이닉스', sectorId: 'KR_SEMIS_IT', market: 'KR' }),
  Object.freeze({ code: '005380', name: '현대차', sectorId: 'KR_AUTO_BATT', market: 'KR' }),
  Object.freeze({ code: '051910', name: 'LG화학', sectorId: 'KR_CHEM', market: 'KR' }),
  Object.freeze({ code: '097950', name: 'CJ제일제당', sectorId: 'KR_FOOD_BEV', market: 'KR' }),
  Object.freeze({ code: '105560', name: 'KB금융', sectorId: 'KR_FINANCIALS', market: 'KR' }),
]);

module.exports = { MOS_BOARD_WATCHLIST };
