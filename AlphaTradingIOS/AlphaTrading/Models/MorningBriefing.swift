import Foundation

/// GET /api/alerts/briefing/latest — weekday 08:00 KST morning briefing (alerts only).
struct MorningBriefingResponse: Decodable {
    let ok: Bool?
    let paperLive: Bool?
    let wouldExecEnter: Bool?
    let asOf: String?
    let marketDate: String?
    let marketClosed: Bool?
    let partial: Bool?
    let priceBasis: String?
    let disclaimer: String?
    let note: String?
    let holdings: [BriefingHolding]?
    let totals: BriefingTotals?
    let verdicts: [BriefingVerdict]?
    let mos: BriefingMos?
    let macro: BriefingMacro?
    let usOvernight: BriefingUsOvernight?
    let news: BriefingNews?
    let missing: [String]?

    var headlineDate: String {
        guard let marketDate, marketDate.count >= 10 else { return "아침 브리핑" }
        let month = Int(marketDate.dropFirst(5).prefix(2)) ?? 0
        let day = Int(marketDate.suffix(2)) ?? 0
        return "\(month)/\(day) 아침 브리핑"
    }

    func verdict(for code: String) -> BriefingVerdict? {
        verdicts?.first { $0.code == code }
    }
}

struct BriefingHolding: Decodable, Identifiable {
    var id: String { code }
    let code: String
    let name: String
    let qty: Double?
    let prevClose: Double?
    let changePct: Double?
    let marketValue: Double?
    let avgPrice: Double?
    let pnl: Double?
    let pnlPct: Double?
    let priceBasis: String?
    let stale: Bool?
    let unavailable: Bool?
}

struct BriefingTotals: Decodable {
    let marketValue: Double?
    let pnl: Double?
    let priceBasis: String?
    let priceIncomplete: Bool?
}

struct BriefingVerdict: Decodable, Identifiable {
    var id: String { code }
    let code: String
    let name: String?
    let label: String
    let reasonCodes: [String]?
}

struct BriefingMos: Decodable {
    let enterCount: Int?
    let unavailable: Bool?
    let items: [BriefingMosItem]?
}

struct BriefingMosItem: Decodable, Identifiable {
    var id: String { code }
    let code: String
    let name: String
    let d: Double?
    let r20: Double?
    let Enter: Bool?
    let wouldExecEnter: Bool?
    let f: Double?
    let S_F_mkt: Int?
    let label: String?
    let unavailable: Bool?
}

struct BriefingMacro: Decodable {
    let unavailable: Bool?
    let vix: Double?
    let dVix5d: Double?
    let usdKrw: Double?
    let dFx5d: Double?
    let krUsDdGap: Double?
    let fredMood: String?
    let bits: BriefingMacroBits?
}

struct BriefingMacroBits: Decodable {
    let C_vix: Int?
    let C_fx: Int?
    let C_kr: Int?
}

struct BriefingUsOvernight: Decodable {
    let session: String?
    let unavailable: Bool?
    let context: String?
    let items: [BriefingUsItem]?
}

struct BriefingUsItem: Decodable, Identifiable {
    var id: String { symbol }
    let symbol: String
    let name: String?
    let close: Double?
    let changePct: Double?
    let asOf: String?
    let unavailable: Bool?
}

struct BriefingNews: Decodable {
    let unavailable: Bool?
    let llm: Bool?
    let summary: String?
    let byTicker: [String: [BriefingNewsItem]]?
    let general: [BriefingNewsItem]?
}

struct BriefingNewsItem: Decodable, Identifiable {
    var id: String { url }
    let title: String
    let source: String?
    let url: String
    let publishedAt: String?
    let tag: String?
    let stale: Bool?
}

enum BriefingFormat {
    static let fallbackDisclaimer = "알림·참고용입니다. 투자 권유가 아닙니다. Paper/Live 실주문은 잠겨 있습니다. 숫자는 전일 종가·공개 시세 기준일 수 있고, 지연·누락이 있을 수 있습니다. 판단과 주문은 본인 책임입니다."

    static func won(_ value: Double?) -> String {
        guard let value else { return "데이터 없음" }
        let formatter = NumberFormatter()
        formatter.locale = Locale(identifier: "ko_KR")
        formatter.numberStyle = .decimal
        formatter.maximumFractionDigits = 0
        let text = formatter.string(from: NSNumber(value: value)) ?? "-"
        return "\(text)원"
    }

    static func percent(_ value: Double?) -> String {
        guard let value else { return "데이터 없음" }
        return String(format: "%+.2f%%", value)
    }

    static func qty(_ value: Double?) -> String {
        guard let value else { return "-" }
        return "\(Int(value))주"
    }
}
