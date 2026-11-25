FROM golang:1.26-alpine AS build
WORKDIR /src
ENV CGO_ENABLED=0
COPY go.mod go.sum ./
RUN go mod download
COPY . .
RUN go build -trimpath -ldflags="-s -w" -o /out/rekaptf .

FROM gcr.io/distroless/static-debian12:nonroot
COPY --from=build /out/rekaptf /rekaptf
EXPOSE 8080
USER nonroot
ENTRYPOINT ["/rekaptf"]
