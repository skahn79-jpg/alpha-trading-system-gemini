import SwiftUI

struct DashboardView: View {
    @StateObject private var viewModel = DashboardViewModel()
    @State private var tradeReport: TradeReport?
    @State private var featured: FeaturedSignalsResponse?
    @State private var axiosNews: AxiosNewsResponse?
    @State private var trumpNews: TrumpNewsResponse?
    @State private var fx: FxResponse?
    @State private var sectorTrends: SectorTrendsResponse?
    @State private var mosBoard: MosBoardResponse?
    @State private var morningBriefing: MorningBriefingResponse?
    @State private var showBriefingDetail = false
    // 환율 실시간 갱신 (30초)
    private let fxTimer = Timer.publish(every: 30, on: .main, in: .common).autoconnect()

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    Text("시장 요약")
                        .font(.paperlogy(22, weight: .bold))
                        .foregroundStyle(AppTheme.textPrimary)

                    if viewModel.isLoading && viewModel.indices.isEmpty {
                        LoadingView()
                            .frame(height: 180)
                    } else if let error = viewModel.errorMessage {
                        Text(error)
                            .font(.paperlogy(14))
                            .foregroundStyle(AppTheme.down)
                    } else {
                        LazyVGrid(columns: [GridItem(.flexible()), GridItem(.flexible())], spacing: 12) {
                            ForEach(viewModel.indices) { index in
                                IndexCardView(index: index)
                            }
                        }
                    }

                    // 요약(위): 지수 → 아침 브리핑 → MOS → 환율 → 수출입
                    morningBriefingSection
                    mosOpportunitySection
                    fxSection
                    tradeSummarySection
                    // 세부(아래): 특징 종목 → 업종 → 뉴스
                    featuredSection
                    sectorTrendsSection
                    axiosNewsSection
                    trumpNewsSection
                }
                .padding(16)
            }
            .background(AppTheme.background)
            .navigationTitle("대시보드")
            .navigationDestination(for: Stock.self) { stock in
                StockDetailView(stock: stock)
            }
            .refreshable { await loadAll() }
            .task { await loadAll() }
            .onReceive(fxTimer) { _ in
                Task { fx = try? await APIClient.shared.get("/api/fx") as FxResponse }
            }
        }
    }

    private func loadAll() async {
        async let indexTask: Void = viewModel.load()
        // 부가 섹션은 실패해도 대시보드를 막지 않음
        async let tradeTask = try? APIClient.shared.get("/api/trade/report") as TradeReport
        async let featuredTask = try? APIClient.shared.get("/api/signals/featured") as FeaturedSignalsResponse
        async let newsTask = try? APIClient.shared.get("/api/news/axios") as AxiosNewsResponse
        async let trumpTask = try? APIClient.shared.get("/api/news/trump") as TrumpNewsResponse
        async let fxTask = try? APIClient.shared.get("/api/fx") as FxResponse
        async let sectorTask = try? APIClient.shared.get("/api/sector/trends") as SectorTrendsResponse
        async let mosTask = try? APIClient.shared.get("/api/alerts/mos/board") as MosBoardResponse
        async let briefingTask = try? APIClient.shared.get("/api/alerts/briefing/latest") as MorningBriefingResponse
        _ = await indexTask
        tradeReport = await tradeTask
        featured = await featuredTask
        axiosNews = await newsTask
        trumpNews = await trumpTask
        fx = await fxTask
        sectorTrends = await sectorTask
        mosBoard = await mosTask
        morningBriefing = await briefingTask
    }

    // MARK: - 아침 브리핑 (08:00 KST, 전일 종가)

    @ViewBuilder
    private var morningBriefingSection: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                Image(systemName: "sun.max.fill")
                    .foregroundStyle(AppTheme.accent)
                Text(morningBriefing?.headlineDate ?? "아침 브리핑")
                    .font(.paperlogy(16, weight: .semibold))
                    .foregroundStyle(AppTheme.textPrimary)
                Spacer()
                Text("전일 종가")
                    .font(.paperlogy(10, weight: .medium))
                    .foregroundStyle(AppTheme.textSecondary)
            }

            if morningBriefing == nil {
                Text("오늘 브리핑이 아직 없습니다.")
                    .font(.paperlogy(12))
                    .foregroundStyle(AppTheme.textSecondary)
            } else if morningBriefing?.marketClosed == true {
                Text(morningBriefing?.note ?? "오늘은 휴장입니다. 정규 브리핑을 생략했습니다.")
                    .font(.paperlogy(13))
                    .foregroundStyle(AppTheme.textPrimary)
            } else if let briefing = morningBriefing {
                if briefing.partial == true {
                    Text("일부 데이터를 가져오지 못했습니다.")
                        .font(.paperlogy(11, weight: .medium))
                        .foregroundStyle(AppTheme.down)
                }
                HStack {
                    Text("합계 평가액")
                        .font(.paperlogy(12))
                        .foregroundStyle(AppTheme.textSecondary)
                    Spacer()
                    Text(BriefingFormat.won(briefing.totals?.marketValue))
                        .font(.paperlogy(16, weight: .bold))
                        .foregroundStyle(AppTheme.textPrimary)
                }
                if let holdings = briefing.holdings, !holdings.isEmpty {
                    ForEach(holdings) { holding in
                        Button {
                            showBriefingDetail = true
                        } label: {
                            briefingHoldingRow(holding, verdict: briefing.verdict(for: holding.code))
                        }
                        .buttonStyle(.plain)
                    }
                } else {
                    Text("보유 평가를 표시할 수 없습니다.")
                        .font(.paperlogy(12))
                        .foregroundStyle(AppTheme.textSecondary)
                }
                HStack {
                    Text("진입 후보 \(briefing.mos?.enterCount ?? 0)건")
                        .font(.paperlogy(12, weight: .semibold))
                        .foregroundStyle(AppTheme.accent)
                    Spacer()
                    Text("알림 전용")
                        .font(.paperlogy(10))
                        .foregroundStyle(AppTheme.textSecondary)
                }
            }

            Text(morningBriefing?.disclaimer ?? BriefingFormat.fallbackDisclaimer)
                .font(.paperlogy(9))
                .foregroundStyle(AppTheme.textSecondary)
                .lineLimit(3)
        }
        .padding(16)
        .background(AppTheme.card)
        .clipShape(RoundedRectangle(cornerRadius: 14))
        .sheet(isPresented: $showBriefingDetail) {
            if let briefing = morningBriefing {
                MorningBriefingDetailView(briefing: briefing)
            }
        }
    }

    @ViewBuilder
    private func briefingHoldingRow(_ holding: BriefingHolding, verdict: BriefingVerdict?) -> some View {
        HStack(spacing: 8) {
            Text(verdict?.label ?? "관망")
                .font(.paperlogy(10, weight: .bold))
                .padding(.horizontal, 7)
                .padding(.vertical, 3)
                .background(verdictColor(verdict?.label).opacity(0.2))
                .foregroundStyle(verdictColor(verdict?.label))
                .clipShape(Capsule())
            VStack(alignment: .leading, spacing: 2) {
                Text("\(holding.name) \(BriefingFormat.qty(holding.qty))")
                    .font(.paperlogy(14, weight: .semibold))
                    .foregroundStyle(AppTheme.textPrimary)
                Text(holdingLine(holding))
                    .font(.paperlogy(10))
                    .foregroundStyle(AppTheme.textSecondary)
                    .lineLimit(1)
            }
            Spacer()
            VStack(alignment: .trailing, spacing: 2) {
                Text(BriefingFormat.won(holding.marketValue))
                    .font(.paperlogy(13, weight: .semibold))
                    .foregroundStyle(AppTheme.textPrimary)
                Text(holding.unavailable == true ? "데이터 없음" : BriefingFormat.percent(holding.changePct))
                    .font(.paperlogy(10))
                    .foregroundStyle(changeColor(holding.changePct))
            }
        }
        .padding(.vertical, 4)
    }

    private func holdingLine(_ holding: BriefingHolding) -> String {
        if holding.unavailable == true || holding.prevClose == nil {
            return "전일 종가 데이터 없음"
        }
        let close = BriefingFormat.won(holding.prevClose)
        if let pnl = holding.pnl, holding.avgPrice != nil {
            return "전일 종가 \(close) · 손익 \(BriefingFormat.won(pnl))"
        }
        return "전일 종가 \(close)"
    }

    private func verdictColor(_ label: String?) -> Color {
        switch label {
        case "분할익절": return AppTheme.up
        case "추격금지": return AppTheme.down
        case "보유": return AppTheme.accent
        default: return AppTheme.textSecondary
        }
    }

    private func changeColor(_ value: Double?) -> Color {
        guard let value else { return AppTheme.textSecondary }
        if value > 0 { return AppTheme.up }
        if value < 0 { return AppTheme.down }
        return AppTheme.textSecondary
    }

    // MARK: - MOS 기회 (요약)

    @ViewBuilder
    private var mosOpportunitySection: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                Image(systemName: "target")
                    .foregroundStyle(AppTheme.accent)
                Text("MOS 기회")
                    .font(.paperlogy(16, weight: .semibold))
                    .foregroundStyle(AppTheme.textPrimary)
                if let board = mosBoard {
                    Text("후보 \(board.enterCount ?? 0)")
                        .font(.paperlogy(11, weight: .bold))
                        .padding(.horizontal, 8)
                        .padding(.vertical, 3)
                        .background(AppTheme.accent.opacity(0.2))
                        .foregroundStyle(AppTheme.accent)
                        .clipShape(Capsule())
                }
                Spacer()
                Text("알림 전용")
                    .font(.paperlogy(10, weight: .medium))
                    .foregroundStyle(AppTheme.textSecondary)
            }

            if mosBoard == nil {
                Text("불러오는 중…")
                    .font(.paperlogy(12))
                    .foregroundStyle(AppTheme.textSecondary)
            } else if let items = mosBoard?.items, !items.isEmpty {
                ForEach(items.prefix(4)) { item in
                    NavigationLink(value: item.asStock) {
                        HStack(spacing: 8) {
                            Text(item.enterLabel)
                                .font(.paperlogy(10, weight: .bold))
                                .padding(.horizontal, 7)
                                .padding(.vertical, 3)
                                .background(((item.Enter == true) ? AppTheme.up : AppTheme.textSecondary).opacity(0.2))
                                .foregroundStyle((item.Enter == true) ? AppTheme.up : AppTheme.textSecondary)
                                .clipShape(Capsule())
                            VStack(alignment: .leading, spacing: 2) {
                                Text(item.name)
                                    .font(.paperlogy(14, weight: .semibold))
                                    .foregroundStyle(AppTheme.textPrimary)
                                HStack(spacing: 6) {
                                    Text(item.discountText)
                                    Text("·")
                                    Text(item.sizeText)
                                    if let sf = item.S_F_mkt {
                                        Text("·")
                                        Text("S_F \(sf)")
                                    }
                                }
                                .font(.paperlogy(10))
                                .foregroundStyle(AppTheme.textSecondary)
                            }
                            Spacer()
                            Image(systemName: "chevron.right")
                                .font(.caption2)
                                .foregroundStyle(AppTheme.textSecondary)
                        }
                        .padding(.vertical, 4)
                    }
                }
                if let note = mosBoard?.disclaimer, !note.isEmpty {
                    Text(note)
                        .font(.paperlogy(9))
                        .foregroundStyle(AppTheme.textSecondary)
                        .lineLimit(2)
                }
            } else {
                Text("현재 워치리스트 후보 없음 (Paper/Live OFF)")
                    .font(.paperlogy(12))
                    .foregroundStyle(AppTheme.textSecondary)
            }
        }
        .padding(16)
        .background(AppTheme.card)
        .clipShape(RoundedRectangle(cornerRadius: 14))
    }

    // MARK: - 실시간 환율

    @ViewBuilder
    private var fxSection: some View {
        if let fx {
            HStack(spacing: 12) {
                fxCard(title: "원/달러", rate: fx.usdKrw)
                fxCard(title: "원/엔 (100엔)", rate: fx.jpy100Krw)
            }
        }
    }

    @ViewBuilder
    private func fxCard(title: String, rate: FxRate?) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(title)
                .font(.paperlogy(11))
                .foregroundStyle(AppTheme.textSecondary)
            Text(rate.map { String(format: "%.2f", $0.price) } ?? "-")
                .font(.paperlogy(20, weight: .bold))
                .foregroundStyle(AppTheme.textPrimary)
                .contentTransition(.numericText())
                .animation(.default, value: rate?.price ?? 0)
            if let changeRate = rate?.changeRate {
                // 환율 상승 = 원화 약세 → 빨강 (국내 관례)
                Text(String(format: "%+.2f%%", changeRate))
                    .font(.paperlogy(11, weight: .semibold))
                    .foregroundStyle(changeRate >= 0 ? AppTheme.down : AppTheme.up)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(14)
        .background(AppTheme.card)
        .clipShape(RoundedRectangle(cornerRadius: 14))
    }

    // MARK: - 악시오스 뉴스

    @ViewBuilder
    private var axiosNewsSection: some View {
        if let news = axiosNews, let items = news.items, !items.isEmpty {
            VStack(alignment: .leading, spacing: 10) {
                HStack {
                    Image(systemName: "newspaper.fill")
                        .foregroundStyle(AppTheme.accent)
                    Text("Axios 뉴스")
                        .font(.paperlogy(16, weight: .semibold))
                        .foregroundStyle(AppTheme.textPrimary)
                    Spacer()
                }
                ForEach(items.prefix(5)) { item in
                    if let url = URL(string: item.link) {
                        Link(destination: url) {
                            HStack(alignment: .top, spacing: 8) {
                                Text("·")
                                    .foregroundStyle(AppTheme.accent)
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(item.title)
                                        .font(.paperlogy(13))
                                        .foregroundStyle(AppTheme.textPrimary)
                                        .multilineTextAlignment(.leading)
                                        .lineLimit(2)
                                    Text(item.timeAgoText)
                                        .font(.paperlogy(10))
                                        .foregroundStyle(AppTheme.textSecondary)
                                }
                                Spacer()
                                Image(systemName: "arrow.up.right")
                                    .font(.caption2)
                                    .foregroundStyle(AppTheme.textSecondary)
                            }
                            .padding(.vertical, 3)
                        }
                    }
                }
            }
            .padding(16)
            .background(AppTheme.card)
            .clipShape(RoundedRectangle(cornerRadius: 14))
        }
    }

    // MARK: - 트럼프 정책·미디어 관찰

    @ViewBuilder
    private var trumpNewsSection: some View {
        if let news = trumpNews, let topics = news.topics, !topics.isEmpty {
            VStack(alignment: .leading, spacing: 10) {
                HStack {
                    Image(systemName: "megaphone.fill")
                        .foregroundStyle(AppTheme.accent)
                    Text("트럼프 정책·미디어 관찰")
                        .font(.paperlogy(16, weight: .semibold))
                        .foregroundStyle(AppTheme.textPrimary)
                    Spacer()
                }
                ForEach(topics) { topic in
                    if !topic.items.isEmpty {
                        Text(topic.topic)
                            .font(.paperlogy(13, weight: .semibold))
                            .foregroundStyle(AppTheme.accent)
                            .padding(.top, 2)
                        ForEach(topic.items.prefix(4)) { item in
                            if let url = URL(string: item.link) {
                                Link(destination: url) {
                                    HStack(alignment: .top, spacing: 8) {
                                        Text("·")
                                            .foregroundStyle(AppTheme.accent)
                                        VStack(alignment: .leading, spacing: 2) {
                                            Text(item.title)
                                                .font(.paperlogy(13))
                                                .foregroundStyle(AppTheme.textPrimary)
                                                .multilineTextAlignment(.leading)
                                                .lineLimit(2)
                                            HStack(spacing: 6) {
                                                if let source = item.source {
                                                    Text(source)
                                                        .font(.paperlogy(10))
                                                        .foregroundStyle(AppTheme.textSecondary)
                                                }
                                                Text(item.timeAgoText)
                                                    .font(.paperlogy(10))
                                                    .foregroundStyle(AppTheme.textSecondary)
                                            }
                                        }
                                        Spacer()
                                        Image(systemName: "arrow.up.right")
                                            .font(.caption2)
                                            .foregroundStyle(AppTheme.textSecondary)
                                    }
                                    .padding(.vertical, 3)
                                }
                            }
                        }
                    }
                }
            }
            .padding(16)
            .background(AppTheme.card)
            .clipShape(RoundedRectangle(cornerRadius: 14))
        }
    }

    // MARK: - 수출입 요약

    @ViewBuilder
    private var tradeSummarySection: some View {
        if let report = tradeReport, let latest = report.latest {
            NavigationLink {
                TradeReportView()
            } label: {
                VStack(alignment: .leading, spacing: 8) {
                    HStack {
                        Image(systemName: "shippingbox.fill")
                            .foregroundStyle(AppTheme.accent)
                        Text("한국 수출입")
                            .font(.paperlogy(16, weight: .semibold))
                            .foregroundStyle(AppTheme.textPrimary)
                        Text(report.trendLabel)
                            .font(.paperlogy(11, weight: .bold))
                            .padding(.horizontal, 8)
                            .padding(.vertical, 3)
                            .background(trendColor(report.trend).opacity(0.2))
                            .foregroundStyle(trendColor(report.trend))
                            .clipShape(Capsule())
                        Spacer()
                        Image(systemName: "chevron.right")
                            .font(.caption)
                            .foregroundStyle(AppTheme.textSecondary)
                    }
                    HStack(spacing: 16) {
                        dashboardStat("수출(\(latest.month))", latest.exportsBillionText, latest.exportsYoY)
                        dashboardStat("무역수지", latest.balanceBillionText, nil)
                        if let yoy = latest.importsYoY {
                            dashboardStat("수입 전년比", String(format: "%+.1f%%", yoy), nil)
                        }
                    }
                }
                .padding(16)
                .background(AppTheme.card)
                .clipShape(RoundedRectangle(cornerRadius: 14))
            }
        }
    }

    private func dashboardStat(_ title: String, _ value: String, _ yoy: Double?) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(title)
                .font(.paperlogy(10))
                .foregroundStyle(AppTheme.textSecondary)
            Text(value)
                .font(.paperlogy(14, weight: .bold))
                .foregroundStyle(AppTheme.textPrimary)
            if let yoy {
                Text(String(format: "전년比 %+.1f%%", yoy))
                    .font(.paperlogy(9))
                    .foregroundStyle(yoy >= 0 ? AppTheme.up : AppTheme.down)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func trendColor(_ trend: String?) -> Color {
        switch trend {
        case "increase": return AppTheme.up
        case "decrease": return AppTheme.down
        default: return AppTheme.accent
        }
    }

    // MARK: - 특징 종목 (바닥·상승 전환 신호)

    @ViewBuilder
    private var featuredSection: some View {
        if let featured, !featured.results.isEmpty {
            VStack(alignment: .leading, spacing: 10) {
                HStack {
                    Image(systemName: "sparkle.magnifyingglass")
                        .foregroundStyle(AppTheme.accent)
                    Text("특징 종목")
                        .font(.paperlogy(16, weight: .semibold))
                        .foregroundStyle(AppTheme.textPrimary)
                    Spacer()
                    NavigationLink {
                        FeaturedSignalsView()
                    } label: {
                        Text("전체 보기")
                            .font(.paperlogy(12, weight: .medium))
                            .foregroundStyle(AppTheme.accent)
                    }
                }
                ForEach(featured.results.prefix(3)) { stock in
                    NavigationLink(value: stock.asStock) {
                        HStack(spacing: 8) {
                            Text(stock.kindLabel)
                                .font(.paperlogy(10, weight: .bold))
                                .padding(.horizontal, 7)
                                .padding(.vertical, 3)
                                .background((stock.kind == "turn" ? AppTheme.up : AppTheme.accent).opacity(0.2))
                                .foregroundStyle(stock.kind == "turn" ? AppTheme.up : AppTheme.accent)
                                .clipShape(Capsule())
                            VStack(alignment: .leading, spacing: 2) {
                                Text(stock.name)
                                    .font(.paperlogy(14, weight: .semibold))
                                    .foregroundStyle(AppTheme.textPrimary)
                                Text(stock.reasons.prefix(2).joined(separator: " · "))
                                    .font(.paperlogy(10))
                                    .foregroundStyle(AppTheme.textSecondary)
                                    .lineLimit(1)
                            }
                            Spacer()
                            if let score = stock.score {
                                Text("\(score)점")
                                    .font(.paperlogy(12, weight: .bold))
                                    .foregroundStyle(AppTheme.accent)
                            }
                            Image(systemName: "chevron.right")
                                .font(.caption2)
                                .foregroundStyle(AppTheme.textSecondary)
                        }
                        .padding(.vertical, 4)
                    }
                }
            }
            .padding(16)
            .background(AppTheme.card)
            .clipShape(RoundedRectangle(cornerRadius: 14))
        }
    }

    // MARK: - 유망 업종 TOP5

    @ViewBuilder
    private var sectorTrendsSection: some View {
        if let trends = sectorTrends {
            let top = trends.top ?? []
            VStack(alignment: .leading, spacing: 10) {
                HStack {
                    Text("🔥 유망 업종 TOP5")
                        .font(.paperlogy(16, weight: .semibold))
                        .foregroundStyle(AppTheme.textPrimary)
                    Spacer()
                }
                if (trends.building ?? false) || top.isEmpty {
                    Text("집계 중")
                        .font(.paperlogy(12))
                        .foregroundStyle(AppTheme.textSecondary)
                } else {
                    ForEach(top.prefix(5), id: \.rank) { item in
                        HStack(alignment: .top, spacing: 10) {
                            Text("\(item.rank)")
                                .font(.paperlogy(13, weight: .bold))
                                .foregroundStyle(AppTheme.accent)
                                .frame(width: 20, alignment: .center)
                            VStack(alignment: .leading, spacing: 2) {
                                Text(item.sector)
                                    .font(.paperlogy(14, weight: .semibold))
                                    .foregroundStyle(AppTheme.textPrimary)
                                if let reason = item.reason, !reason.isEmpty {
                                    Text(reason)
                                        .font(.paperlogy(10))
                                        .foregroundStyle(AppTheme.textSecondary)
                                        .lineLimit(2)
                                }
                            }
                            Spacer()
                            if let ret1m = item.ret1m {
                                // 국내 관례: 상승 빨강(up), 하락 파랑(down)
                                Text(String(format: "%+.1f%%", ret1m))
                                    .font(.paperlogy(13, weight: .bold))
                                    .foregroundStyle(ret1m >= 0 ? AppTheme.up : AppTheme.down)
                            }
                        }
                        .padding(.vertical, 4)
                    }
                }
            }
            .padding(16)
            .background(AppTheme.card)
            .clipShape(RoundedRectangle(cornerRadius: 14))
        }
    }
}

// MARK: - 유망 업종 응답 모델

struct SectorTrendsResponse: Decodable {
    let ok: Bool?
    let top: [SectorTrend]?
    let note: String?
    let building: Bool?
}

struct SectorTrend: Decodable {
    let rank: Int
    let sector: String
    let ret1w: Double?
    let ret1m: Double?
    let ret3m: Double?
    let reason: String?
    let exportNote: String?
    let leaders: [SectorLeader]?
}

struct SectorLeader: Decodable {
    let code: String
    let name: String
}

struct MorningBriefingDetailView: View {
    let briefing: MorningBriefingResponse
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    if briefing.marketClosed == true {
                        Text(briefing.note ?? "오늘은 휴장입니다.")
                            .font(.paperlogy(14))
                            .foregroundStyle(AppTheme.textPrimary)
                    } else {
                        holdingsBlock
                        mosBlock
                        macroBlock
                        usBlock
                        newsBlock
                    }
                    Text(briefing.disclaimer ?? BriefingFormat.fallbackDisclaimer)
                        .font(.paperlogy(11))
                        .foregroundStyle(AppTheme.textSecondary)
                }
                .padding(16)
            }
            .background(AppTheme.background)
            .navigationTitle(briefing.headlineDate)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("닫기") { dismiss() }
                }
            }
        }
    }

    @ViewBuilder
    private var holdingsBlock: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("보유 평가 · 전일 종가")
                .font(.paperlogy(15, weight: .semibold))
                .foregroundStyle(AppTheme.textPrimary)
            Text("합계 \(BriefingFormat.won(briefing.totals?.marketValue))")
                .font(.paperlogy(13))
                .foregroundStyle(AppTheme.textSecondary)
            ForEach(briefing.holdings ?? []) { holding in
                let verdict = briefing.verdict(for: holding.code)
                VStack(alignment: .leading, spacing: 2) {
                    Text("\(holding.name) · \(verdict?.label ?? "관망")")
                        .font(.paperlogy(14, weight: .semibold))
                        .foregroundStyle(AppTheme.textPrimary)
                    if holding.unavailable == true || holding.prevClose == nil {
                        Text("데이터 없음")
                            .font(.paperlogy(12))
                            .foregroundStyle(AppTheme.textSecondary)
                    } else {
                        Text("\(BriefingFormat.qty(holding.qty)) · 종가 \(BriefingFormat.won(holding.prevClose)) · \(BriefingFormat.percent(holding.changePct))")
                            .font(.paperlogy(12))
                            .foregroundStyle(AppTheme.textSecondary)
                        Text("평가액 \(BriefingFormat.won(holding.marketValue))\(holding.pnl == nil ? "" : " · 손익 \(BriefingFormat.won(holding.pnl))")")
                            .font(.paperlogy(12))
                            .foregroundStyle(AppTheme.textSecondary)
                    }
                    if let reason = verdict?.reasonCodes?.first {
                        Text(reason)
                            .font(.paperlogy(11))
                            .foregroundStyle(AppTheme.accent)
                    }
                }
                .padding(.vertical, 4)
            }
        }
    }

    @ViewBuilder
    private var mosBlock: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text("MOS 진입 후보 \(briefing.mos?.enterCount ?? 0)건 · 알림 전용")
                .font(.paperlogy(15, weight: .semibold))
                .foregroundStyle(AppTheme.textPrimary)
            ForEach((briefing.mos?.items ?? []).prefix(6)) { item in
                Text("\(item.name) · \(item.label ?? ((item.Enter == true) ? "진입 후보" : "관찰"))")
                    .font(.paperlogy(13))
                    .foregroundStyle(AppTheme.textPrimary)
            }
        }
    }

    @ViewBuilder
    private var macroBlock: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text("매크로")
                .font(.paperlogy(15, weight: .semibold))
                .foregroundStyle(AppTheme.textPrimary)
            if briefing.macro?.unavailable == true {
                Text("매크로 데이터를 가져오지 못했습니다.")
                    .font(.paperlogy(12))
                    .foregroundStyle(AppTheme.textSecondary)
            } else {
                Text("VIX \(briefing.macro?.vix.map { String(format: "%.1f", $0) } ?? "데이터 없음") · USD/KRW \(briefing.macro?.usdKrw.map { String(format: "%.1f", $0) } ?? "데이터 없음")")
                    .font(.paperlogy(12))
                    .foregroundStyle(AppTheme.textSecondary)
                Text("FRED \(moodLabel(briefing.macro?.fredMood))")
                    .font(.paperlogy(12))
                    .foregroundStyle(AppTheme.textSecondary)
            }
        }
    }

    @ViewBuilder
    private var usBlock: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text("야간 미국장 · 정규장 종가")
                .font(.paperlogy(15, weight: .semibold))
                .foregroundStyle(AppTheme.textPrimary)
            if briefing.usOvernight?.unavailable == true {
                Text("미국장 데이터를 가져오지 못했습니다.")
                    .font(.paperlogy(12))
                    .foregroundStyle(AppTheme.textSecondary)
            } else {
                ForEach(briefing.usOvernight?.items ?? []) { item in
                    if item.unavailable == true || item.close == nil {
                        Text("\(item.name ?? item.symbol) · 데이터 없음")
                            .font(.paperlogy(12))
                            .foregroundStyle(AppTheme.textSecondary)
                    } else {
                        Text("\(item.name ?? item.symbol) \(String(format: "%.2f", item.close ?? 0)) · \(BriefingFormat.percent(item.changePct))")
                            .font(.paperlogy(12))
                            .foregroundStyle(AppTheme.textPrimary)
                    }
                }
                if let context = briefing.usOvernight?.context, !context.isEmpty {
                    Text(context)
                        .font(.paperlogy(11))
                        .foregroundStyle(AppTheme.textSecondary)
                }
            }
        }
    }

    @ViewBuilder
    private var newsBlock: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text("뉴스")
                .font(.paperlogy(15, weight: .semibold))
                .foregroundStyle(AppTheme.textPrimary)
            let items = (briefing.news?.general ?? []) + (briefing.news?.byTicker?.values.flatMap { $0 } ?? [])
            if items.isEmpty {
                Text(briefing.news?.unavailable == true ? "뉴스를 가져오지 못했습니다." : "표시할 뉴스가 없습니다.")
                    .font(.paperlogy(12))
                    .foregroundStyle(AppTheme.textSecondary)
            } else {
                ForEach(Array(items.prefix(6))) { item in
                    if let url = URL(string: item.url) {
                        Link(destination: url) {
                            Text(item.title)
                                .font(.paperlogy(12))
                                .foregroundStyle(AppTheme.textPrimary)
                                .multilineTextAlignment(.leading)
                        }
                    }
                }
            }
        }
    }

    private func moodLabel(_ mood: String?) -> String {
        switch mood {
        case "risk_on": return "유동성 우호"
        case "risk_off": return "유동성 부담"
        case "mixed": return "혼조"
        default: return "데이터 없음"
        }
    }
}
