# Relais WhatsApp du module Communications (whatsmeow, Go). Construit par Workers Builds au push sur main
# (bloc [[containers]] de wrangler.toml). Binaire statique, image finale de quelques Mo, instance « lite » (256 Mio).
FROM golang:1.26-alpine AS build
RUN apk add --no-cache gcc musl-dev
WORKDIR /src
# Versions figées par go.mod et go.sum (sommes vérifiées au téléchargement) : une mise à jour passe par une PR.
COPY go.mod go.sum ./
RUN go mod download && go mod verify
COPY *.go ./
RUN go test ./... && CGO_ENABLED=1 go build -tags "whatsmeow sqlite_omit_load_extension" -ldflags '-s -w -extldflags "-static"' -o /relay .

FROM alpine:3
RUN apk add --no-cache ca-certificates && adduser -D -u 10001 relay
COPY --from=build /relay /usr/local/bin/relay
USER relay
ENV RELAY_DIR=/tmp
EXPOSE 8080
ENTRYPOINT ["/usr/local/bin/relay"]
