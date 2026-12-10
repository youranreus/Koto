import Foundation

public struct ReconnectBackoffPolicy: Sendable, Equatable {
    public let initialDelay: Duration
    public let maxDelay: Duration
    public let multiplier: Double
    public let jitterRatio: Double

    public init(
        initialDelay: Duration = .milliseconds(250),
        maxDelay: Duration = .seconds(15),
        multiplier: Double = 2.0,
        jitterRatio: Double = 0.25
    ) {
        self.initialDelay = initialDelay
        self.maxDelay = maxDelay
        self.multiplier = max(1.0, multiplier)
        self.jitterRatio = min(max(0.0, jitterRatio), 1.0)
    }

    /// Computes a jittered exponential backoff delay for a 1-based attempt counter.
    /// `randomUnit` returns a value in `[0.0, 1.0]`, mapped to `[-jitterRatio, +jitterRatio]`.
    public func delay(
        forAttempt attempt: Int,
        randomUnit: () -> Double = { Double.random(in: 0.0...1.0) }
    ) -> Duration {
        let clampedAttempt = max(1, attempt)
        let baseSeconds = initialDelay.asSeconds * pow(multiplier, Double(clampedAttempt - 1))
        let cappedSeconds = min(baseSeconds, maxDelay.asSeconds)
        let clampedUnit = min(max(0.0, randomUnit()), 1.0)
        let jitterFactor = 1.0 + ((clampedUnit * 2.0) - 1.0) * jitterRatio
        let finalSeconds = max(0.0, cappedSeconds * jitterFactor)
        return .nanoseconds(Int64((finalSeconds * 1_000_000_000.0).rounded()))
    }
}

extension Duration {
    var asSeconds: Double {
        let (seconds, attoseconds) = components
        return Double(seconds) + (Double(attoseconds) / 1_000_000_000_000_000_000.0)
    }
}
