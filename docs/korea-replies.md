# Land in Korea 자동 답글 운영

기존 GitHub Actions 세 개가 main에서 실행된다. 예약 시각은 매시 22분(Bluesky, Mastodon), 37분(Threads), 52분(Facebook, Instagram)이다. 실행 대기 시간에 따라 늦어질 수 있다. 수동 실행 기본값은 미리보기다.

- 전체 중지는 data/korea_reply_config.json의 enabled를 false로 바꾼다. 채널별 중지는 channels에서 이름을 뺀다.
- 7일 이내의 직접 질문을 대상으로 한다. Meta는 최근 게시물 25개, 게시물당 최대 250개 댓글을 조회한다. Bluesky는 최근 알림 100개, Mastodon은 알림 40개 또는 최근 공개 게시물 25개의 직접 답글을 확인한다. 공개 키워드 검색은 건수만 집계한다.
- 네 언어별 검색어는 lib/korea-replies/terms.json에서 관리한다. data/topic_blog_links.json에 추가된 새 주제는 실행 시 모델이 검색어를 제안한다. 검색어 오류가 있으면 기본 여행 검색어를 쓴다.
- 답글은 자동 응답임을 밝힌다. 고정 문답 외에는 기존 Groq 연결로 질문과 게시물 문맥을 분류하고 본문 인용문과 번역을 대조한다. 가이드 링크 요청이 있을 때만 페이지를 확인해 출처 추적 링크를 붙인다.
- GitHub Actions 실행 요약에 수집·보류·발송 수가 표시된다. data/korea_reply_state.json에는 원문 없이 해시와 상태를 저장한다. review 항목은 수신함을 다시 조회할 때 재검토한다. 보류 기록은 30일을 기준으로 정리한다. Git 이력에는 이전 버전이 남는다.
- 모든 채널 합계 45분에 최대 1건, 24시간에 최대 6건이다. 동일 채널 작성자는 7일, 같은 답변은 24시간 동안 제한한다. pending은 발송 여부 미확정이므로 채널의 실제 답글을 확인하기 전에는 해제하지 않는다. 계정 차단 신호는 data/engagement_halt.json을 확인한다.
- 변경 검사는 저장소 루트에서 node --test lib/korea-replies/review.test.js 로 실행한다. GitHub Actions의 Land in Korea reply validation은 실제 발송 없이 사이트, 모델, 검색과 수신함 연결을 확인한다.
